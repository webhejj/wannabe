/**
 * Where a context's dumps are fetched from, spec.dumps.from in its database.yaml: a directory, "host:dir" over
 * ssh, or a mapping naming an object store, s3 or azure. Each source does two things, list its file names and
 * download one; choosing a dump and checking it stay in database.ts, the same for all of them.
 *
 * Both object stores are plain HTTP GETs and an XML listing; they differ in how a request is authorized. S3
 * requests are signed here (AWS Signature Version 4) rather than through Bun.S3Client, which sends an
 * AWS_SESSION_TOKEN from the environment along with configured keys, and unpacks an object stored with
 * Content-Encoding: gzip, so that a .gz dump arrives as something else.
 */
import { createHash, createHmac } from "node:crypto";
import { closeSync, copyFileSync, existsSync, openSync, readdirSync, writeSync } from "node:fs";
import { join } from "node:path";
import { readValue } from "../src/config.ts";
import { capture, configPath, die, wannabeDir } from "./plugin.ts";
import { getSecret } from "./secret.ts";

export interface DumpSource {
  /** The source in words, for messages; never holds a credential. */
  where: string;
  /** Every file name at the source, in no particular order. */
  names(): Promise<string[]>;
  /** Writes the named file to a path; false when it changed meanwhile. Exits 1 when it cannot be fetched. */
  download(file: string, path: string): Promise<boolean>;
}

/** The fields each object store takes, besides optional ones. */
const STORES = {
  s3: { required: ["endpoint", "bucket", "accessKeySecret", "secretKeySecret"], optional: ["prefix", "region"] },
  azure: { required: ["container", "sasSecret"], optional: ["prefix"] },
};

export async function dumpSource(context: string): Promise<DumpSource> {
  const file = `.wannabe/${context}/database.yaml`;
  const from = await readValue(wannabeDir, `${context}/database`, "spec.dumps.from");
  if (!from) return die(3, `context '${context}' has no dumps to fetch (spec.dumps.from in ${file})`);
  if (typeof from === "object") return objectStore(from as Record<string, unknown>, file);

  const text = String(from);
  // Without this, a URL would be taken for a host called "https". Not repeated, as it may hold a token.
  if (/^(https?|s3):\/\//i.test(text)) die(1, `spec.dumps.from in ${file} is a URL; give an s3 or azure mapping instead`);
  const remote = /^([^/:]+):(.*)$/.exec(text);
  return remote ? overSsh(remote[1], remote[2]) : directory(configPath(`${context}/database`, text));
}

function directory(dir: string): DumpSource {
  return {
    where: dir,
    async names() {
      return existsSync(dir) ? readdirSync(dir) : die(1, `${dir} not found`);
    },
    async download(file, path) {
      copyFileSync(join(dir, file), path);
      return true;
    },
  };
}

function overSsh(host: string, dir: string): DumpSource {
  return {
    where: `${host}:${dir}`,
    async names() {
      const listing = capture(["ssh", host, `ls '${dir}'`]);
      if (listing.code !== 0) die(1, `cannot list ${host}:${dir}: ${listing.stderr.trim()}`);
      return listing.stdout.split("\n");
    },
    async download(file, path) {
      const copy = Bun.spawnSync(["scp", "-q", `${host}:${dir}/${file}`, path], { stdio: ["ignore", 2, 2] });
      if (copy.exitCode !== 0) die(1, `scp failed for ${file}`);
      return true;
    },
  };
}

async function objectStore(from: Record<string, unknown>, file: string): Promise<DumpSource> {
  const field = `spec.dumps.from in ${file}`;
  const [kind, ...more] = Object.keys(from);
  if (more.length || (kind !== "s3" && kind !== "azure")) die(1, `${field} must be a path, host:dir, or a mapping with either s3 or azure`);
  const settings = (from[kind] ?? {}) as Record<string, unknown>;
  const { required, optional } = STORES[kind];
  for (const key of required) if (!settings[key]) die(1, `no ${kind}.${key} under ${field}`);
  for (const key of Object.keys(settings)) if (![...required, ...optional].includes(key)) die(1, `unknown ${kind}.${key} under ${field}`);
  const text = (key: string) => String(settings[key] ?? "");

  const prefix = text("prefix").replace(/^\/+|\/+$/g, "");
  const folder = prefix && `${prefix}/`;
  return kind === "s3" ? s3(text, folder, field) : azure(text, folder, field);
}

/** A configured URL, without a trailing slash. Refuses one that carries a credential, without repeating it. */
function storeUrl(value: string, name: string, field: string): URL {
  const url = URL.canParse(value) ? new URL(value) : die(1, `${name} under ${field} is not a URL`);
  if (!/^https?:$/.test(url.protocol)) die(1, `${name} under ${field} must start with http:// or https://`);
  if (url.username || url.password || url.search || url.hash) {
    die(1, `${name} under ${field} must be the address alone: credentials and tokens belong in a secret`);
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url;
}

/** An authorized GET, of a range of bytes when one is given; `doing` says what for, in a message. */
type Request = (url: string, doing: string, range?: string) => Promise<Response>;

const withoutSlash = (url: URL) => url.href.replace(/\/$/, "");

async function s3(text: (key: string) => string, folder: string, field: string): Promise<DumpSource> {
  const base = `${withoutSlash(storeUrl(text("endpoint"), "s3.endpoint", field))}/${encode(text("bucket"))}`;
  const keys = { accessKey: await getSecret(text("accessKeySecret")), secretKey: await getSecret(text("secretKeySecret")) };
  const region = text("region") || "us-east-1";
  const where = `${base}/${folder}`;
  const request: Request = (url, doing, range) => httpGet(url, signS3(url, keys, region, new Date()), doing, range);
  return {
    where,
    names: () =>
      listing(where, folder, { root: "ListBucketResult", entry: "Contents", name: "Key", next: "NextContinuationToken" }, (next) =>
        request(`${base}?${query({ "list-type": "2", delimiter: "/", prefix: folder, "continuation-token": next })}`, `list ${where}`),
      ),
    download: (file, path) => save((range) => request(`${base}/${encodePath(folder + file)}`, `fetch ${file} from ${where}`, range), file, path),
  };
}

async function azure(text: (key: string) => string, folder: string, field: string): Promise<DumpSource> {
  const url = storeUrl(text("container"), "azure.container", field);
  // The token is part of the address, so without TLS it would cross the network readable. An emulator may.
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) die(1, `azure.container under ${field} must start with https://`);
  const base = withoutSlash(url);
  const sas = (await getSecret(text("sasSecret"))).replace(/^\?/, "");
  const where = `${base}/${folder}`;
  const request: Request = (address, doing, range) => httpGet(`${address}${sas}`, {}, doing, range);
  return {
    where,
    names: () =>
      listing(where, folder, { root: "EnumerationResults", entry: "Blob", name: "Name", next: "NextMarker" }, (next) =>
        request(`${base}?${query({ restype: "container", comp: "list", delimiter: "/", prefix: folder, marker: next })}&`, `list ${where}`),
      ),
    download: (file, path) => save((range) => request(`${base}/${encodePath(folder + file)}?`, `fetch ${file} from ${where}`, range), file, path),
  };
}

/** Percent-encodes everything but the unreserved characters, as a signed request requires. */
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodePath = (path: string) => path.split("/").map(encode).join("/");

/** A query string sorted by name, as a signed request requires, leaving out empty values. */
const query = (values: Record<string, string>) =>
  Object.keys(values)
    .filter((name) => values[name])
    .sort()
    .map((name) => `${encode(name)}=${encode(values[name])}`)
    .join("&");

const EMPTY_BODY = createHash("sha256").digest("hex");

/** The headers that authorize a GET of this URL, whose path and query are encoded and sorted as above. */
export function signS3(url: string, keys: { accessKey: string; secretKey: string }, region: string, now: Date): Record<string, string> {
  const { host, pathname, search } = new URL(url);
  const time = now.toISOString().replace(/[-:]|\.\d+/g, "");
  const scope = `${time.slice(0, 8)}/${region}/s3/aws4_request`;
  const signed = "host;x-amz-content-sha256;x-amz-date";
  const canonical = ["GET", pathname, search.slice(1), `host:${host}`, `x-amz-content-sha256:${EMPTY_BODY}`, `x-amz-date:${time}`, "", signed, EMPTY_BODY].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", time, scope, createHash("sha256").update(canonical).digest("hex")].join("\n");
  const key = scope.split("/").reduce<string | Buffer>((k, part) => createHmac("sha256", k).update(part).digest(), `AWS4${keys.secretKey}`);
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return {
    "x-amz-content-sha256": EMPTY_BODY,
    "x-amz-date": time,
    authorization: `AWS4-HMAC-SHA256 Credential=${keys.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
  };
}

/** What went wrong with a connection: its code, as a message might repeat an address holding a token. */
const networkError = (error: unknown) => (error as { code?: string }).code || (error as Error).name;

/** A GET that succeeded, or asked for a range past the end (416); otherwise exits 1 with the store's own reason. Messages never hold the URL. */
async function httpGet(url: string, headers: Record<string, string>, doing: string, range?: string): Promise<Response> {
  let response: Response;
  try {
    // As stored: no unpacking. No redirects: they would take the token elsewhere, and break a signature.
    const all = { ...headers, "accept-encoding": "identity", ...(range ? { range } : {}) };
    response = await fetch(url, { headers: all, redirect: "manual", decompress: false });
  } catch (error) {
    return die(1, `cannot ${doing}: ${networkError(error)}`);
  }
  if (response.status === 200 || (range && [206, 416].includes(response.status))) return response;
  const body = await response.text().catch(() => "");
  const reason = [element(body, "Code"), element(body, "Message").split("\n")[0]].filter(Boolean).join(": ");
  return die(1, `cannot ${doing}: HTTP ${response.status}${reason ? ` ${reason}` : ""}`);
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const unescapeXml = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) =>
    name ? (ENTITIES[name] ?? whole) : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal)),
  );

/** The text of the first element of this name; empty when there is none. */
const element = (xml: string, name: string) => unescapeXml(new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`).exec(xml)?.[1] ?? "");

/** The file names directly in a folder of an object store, asking for page after page. */
async function listing(
  where: string,
  folder: string,
  xml: { root: string; entry: string; name: string; next: string },
  page: (next: string) => Promise<Response>,
): Promise<string[]> {
  const names: string[] = [];
  let next = "";
  do {
    const body = await (await page(next)).text().catch((error) => die(1, `cannot list ${where}: ${networkError(error)}`));
    if (!body.includes(`<${xml.root}`)) die(1, `cannot list ${where}: the answer is not a listing; is the address right?`);
    for (const [entry] of body.matchAll(new RegExp(`<${xml.entry}>.*?</${xml.entry}>`, "gs"))) {
      const name = element(entry, xml.name).slice(folder.length);
      if (name && !name.includes("/")) names.push(name);
    }
    next = element(body, xml.next);
  } while (next);
  return names;
}

/** How much one request fetches. */
const PIECE = 32 * 1024 * 1024;

/**
 * Downloads a file piece by piece, returning false when it changed in between. In pieces because fetch reads ahead
 * of a slow disk without limit, which would hold a large dump in memory; this way it never holds more than one.
 */
async function save(get: (range: string) => Promise<Response>, file: string, path: string): Promise<boolean> {
  let size = 0;
  let total = 0;
  let version: string | undefined;
  const out = openSync(path, "w");
  try {
    do {
      const response = await get(`bytes=${size}-${size + PIECE - 1}`);
      // Nothing at that offset: an empty file, or one that has become shorter.
      if (response.status === 416) return size === 0;
      // Without a Content-Range it is the whole file, from a store that ignores ranges. Not judged by the status:
      // some gateways answer 200 with a piece.
      const range = response.headers.get("content-range");
      const whole = range === null;
      const length = Number(whole ? response.headers.get("content-length") : range.split("/")[1]);
      const found = `${length} ${response.headers.get("etag")} ${response.headers.get("last-modified")}`;
      if (version !== undefined && (whole || found !== version)) return false;
      version = found;
      total = length;
      const before = size;
      for await (const chunk of response.body ?? []) {
        for (let written = 0; written < chunk.length; ) written += writeSync(out, chunk, written);
        size += chunk.length;
      }
      if (whole && !response.headers.has("content-length")) total = size;
      if (whole || size === before) break;
    } while (size < total);
  } catch (error) {
    die(1, `fetching ${file} broke off after ${size} bytes: ${networkError(error)}`);
  } finally {
    closeSync(out);
  }
  if (size !== total) die(1, `fetching ${file} gave ${size} bytes of ${total}`);
  return true;
}
