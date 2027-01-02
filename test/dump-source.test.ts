import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { signS3 } from "../lib/dump-source.ts";
import { BIN, scratch, type Run } from "./helpers.ts";

const KEYS = { accessKey: "example-key", secretKey: "example-secret" };
const SAS = "sv=2024-11-04&sr=c&sp=rl&sig=s3cr3t%2Bsig%3D";
const dump = (rows = 1) => Bun.gzipSync(Buffer.from(Array.from({ length: rows }, () => `insert into t values ('${Math.random()}');\n`).join("")));
const truncated = () => dump(2000).slice(0, 9000);
const day = (n: number) => `app-2026010${n}-100000.sql.gz`;

type Objects = Record<string, Uint8Array<ArrayBuffer>>;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => server?.stop(true));

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const error = (status: number, code: string) => new Response(`<?xml version="1.0"?><Error><Code>${code}</Code><Message>No.\nDetails</Message></Error>`, { status });
/** One page of two keys at a time, so every listing of more is paged. */
const page = (objects: Objects, prefix: string, after: string) => {
  const keys = Object.keys(objects).filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes("/") && key > after).sort();
  return { keys: keys.slice(0, 2), next: keys.length > 2 ? keys[1] : "" };
};
/** Stored compressed, as some uploads are: a client that unpacks it would break a .gz dump. */
// The etag "same" is a gateway that answers a range with 200, as rclone's does.
const object = (request: Request, body: Uint8Array<ArrayBuffer> | undefined, etag = "1") => {
  if (!body) return error(404, "NoSuchKey");
  const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range") ?? "") ?? [];
  if (Number(first) >= body.length) return error(416, "InvalidRange");
  const piece = body.slice(Number(first), Number(last) + 1);
  const headers = { "content-encoding": "gzip", etag, "content-range": `bytes ${first}-${Number(first) + piece.length - 1}/${body.length}` };
  return new Response(piece, { status: etag === "same" ? 200 : 206, headers });
};

/** An S3 store with one bucket, backups, refusing a request that is not signed with KEYS or carries a session token. */
function s3Store(objects: Objects): string[] {
  const requests: string[] = [];
  server = Bun.serve({
    port: 0,
    fetch(request) {
      requests.push(request.url);
      const time = request.headers.get("x-amz-date") ?? "";
      const now = new Date(time.replace(/(....)(..)(..)T(..)(..)(..)Z/, "$1-$2-$3T$4:$5:$6Z"));
      if (request.headers.has("x-amz-security-token")) return error(400, "InvalidToken");
      if (request.headers.get("authorization") !== signS3(request.url, KEYS, "us-east-1", now).authorization) return error(403, "SignatureDoesNotMatch");
      const url = new URL(request.url);
      if (url.pathname !== "/backups") return object(request, objects[decodeURIComponent(url.pathname.slice("/backups/".length))]);
      const { keys, next } = page(objects, url.searchParams.get("prefix") ?? "", url.searchParams.get("continuation-token") ?? "");
      const contents = keys.map((key) => `<Contents><Key>${escape(key)}</Key><Size>1</Size></Contents>`).join("");
      return new Response(`<?xml version="1.0"?><ListBucketResult xmlns="x">${contents}${next && `<NextContinuationToken>${next}</NextContinuationToken>`}</ListBucketResult>`);
    },
  });
  return requests;
}

/** An Azure container, backups, refusing a request without the SAS token. */
function azureStore(objects: Objects): void {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (!request.url.endsWith(SAS)) return error(403, "AuthenticationFailed");
      if (url.pathname !== "/backups") return object(request, objects[decodeURIComponent(url.pathname.slice("/backups/".length))]);
      const { keys, next } = page(objects, url.searchParams.get("prefix") ?? "", url.searchParams.get("marker") ?? "");
      const blobs = keys.map((key) => `<Blob><Name>${escape(key)}</Name></Blob>`).join("");
      return new Response(`\uFEFF<?xml version="1.0"?><EnumerationResults><Blobs>${blobs}<BlobPrefix><Name>myapp/old/</Name></BlobPrefix></Blobs><NextMarker>${next}</NextMarker></EnumerationResults>`);
    },
  });
}

const s3From = (more = "") => `{ s3: { endpoint: "http://127.0.0.1:${server?.port}", bucket: backups, prefix: myapp, accessKeySecret: key-id, secretKeySecret: key-secret${more} } }`;
const azureFrom = () => `{ azure: { container: "http://127.0.0.1:${server?.port}/backups", prefix: /myapp/, sasSecret: sas } }`;

function project(from: string): string {
  const name = "'^app-\\d{8}-\\d{6}\\.sql(\\.gz)?$'";
  const context = "kind: Context\nspec:\n  endpoints: {}\n";
  return scratch({
    ".wannabe/secrets.yaml": "kind: Secrets\nmetadata:\n  name: t\nspec:\n  key-id: {}\n  key-secret: {}\n  sas: {}\n",
    ".wannabe/local/context.yaml": context,
    ".wannabe/local/database.yaml": `kind: Database\nspec:\n  dumps:\n    dir: dumps\n    name: ${name}\n  allow: [dump fetched]\n`,
    ".wannabe/prod/context.yaml": context,
    ".wannabe/prod/database.yaml": `kind: Database\nspec:\n  dumps:\n    from: ${from}\n    name: ${name}\n    maxTries: 2\n  allow: []\n`,
  });
}

const SECRETS = { WANNABE_SECRET_KEY_ID: KEYS.accessKey, WANNABE_SECRET_KEY_SECRET: KEYS.secretKey, WANNABE_SECRET_SAS: `?${SAS}` };
/** Runs wannabe without blocking, as the store it talks to is in this process. Its output never holds a credential. */
async function wannabe(cwd: string, args: string[], extra: Record<string, string> = {}): Promise<Run> {
  const env = { ...process.env, WANNABE_SECRET_STORE: join(cwd, "store"), AWS_SESSION_TOKEN: "stale", ...SECRETS, ...extra };
  const child = Bun.spawn([join(BIN, "wannabe"), ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  for (const secret of [KEYS.accessKey, KEYS.secretKey, "s3cr3t", "Signature="]) expect(stdout + stderr).not.toContain(secret);
  return { code, stdout, stderr };
}
const fetched = (cwd: string, more: string[] = [], extra = {}) => wannabe(cwd, ["database", "dump", "fetched", "--from", "prod", "--to", "local", ...more], extra);
const kept = (cwd: string) => (existsSync(join(cwd, "dumps")) ? readdirSync(join(cwd, "dumps")).sort() : []);

test("S3 requests are signed as in AWS's own example", () => {
  // "GET Bucket (List Objects)" in Amazon S3's documentation of Signature Version 4 in the Authorization header.
  const keys = { accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
  const headers = signS3("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J", keys, "us-east-1", new Date("2013-05-24T00:00:00Z"));
  expect(headers.authorization).toEndWith("Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  expect(headers["x-amz-content-sha256"]).toBe(createHash("sha256").digest("hex"));
});

describe.each([
  ["s3", s3Store, () => s3From()],
  ["azure", azureStore, azureFrom],
])("database dump fetched from %s", (_, store, from) => {
  test("fetches the newest dump in the folder, over several pages, byte for byte", async () => {
    const newest = dump();
    store({ "myapp/a&b.txt": dump(), "myapp/app-latest.sql.gz": dump(), [`myapp/${day(1)}`]: dump(), [`myapp/${day(2)}`]: dump(), [`myapp/${day(3)}`]: newest, [`myapp/old/${day(9)}`]: dump(), [`other/${day(9)}`]: dump() });
    const cwd = project(from());
    const run = await fetched(cwd);
    expect(run.stderr).toContain(`Fetching ${day(3)} from http://127.0.0.1`);
    expect(run.stdout).toBe(`dumps/${day(3)}\n`);
    expect(kept(cwd)).toEqual([day(3)]);
    expect(readFileSync(join(cwd, "dumps", day(3))).equals(Buffer.from(newest))).toBe(true);
  });

  test("falls back past an incomplete dump, up to maxTries", async () => {
    store({ [`myapp/${day(1)}`]: dump(), [`myapp/${day(2)}`]: dump(), [`myapp/${day(3)}`]: truncated() });
    const cwd = project(from());
    expect((await fetched(cwd)).stdout).toBe(`dumps/${day(2)}\n`);
    expect(kept(cwd)).toEqual([day(2)]);
  });

  test("a dry run lists the store and fetches nothing", async () => {
    store({ [`myapp/${day(1)}`]: dump() });
    const cwd = project(from());
    const run = await fetched(cwd, ["--dry-run"]);
    expect(run.code).toBe(0);
    expect(run.stderr).toContain(`dry run: fetch ${day(1)}`);
    expect(kept(cwd)).toEqual([]);
  });

  test("a refused sign-in, a missing file and an empty folder each say so", async () => {
    store({});
    const cwd = project(from());
    const refused = await fetched(cwd, [], { WANNABE_SECRET_KEY_SECRET: "wrong", WANNABE_SECRET_SAS: "sig=wrong" });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/cannot list .*: HTTP 403 \w+: No\.\n/);
    expect((await fetched(cwd, ["--file", day(1)])).stderr).toContain("HTTP 404 NoSuchKey");
    expect((await fetched(cwd)).stderr).toContain("no dump matching");
    expect(kept(cwd)).toEqual([]);
  });

  test("a missing secret says how to store it", async () => {
    store({});
    const run = await fetched(project(from()), [], { WANNABE_SECRET_KEY_ID: "", WANNABE_SECRET_SAS: "" });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("wannabe secret stored");
  });
});

describe("database dump fetched from an object store", () => {
  test("a download that breaks off ends the command, without an older dump or a .part file", async () => {
    const objects = { [`myapp/app-20260101-100000.sql`]: dump(), [`myapp/app-20260102-100000.sql`]: dump() };
    s3Store(objects);
    const listing = server!;
    // In front of the store: passes listings on, and hangs up in the middle of a download.
    const front = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket, data) {
          if (!data.toString().startsWith("GET /backups?")) {
            socket.write("HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nhalf");
            setTimeout(() => socket.end(), 50);
            return;
          }
          const body = `<ListBucketResult>${Object.keys(objects).map((key) => `<Contents><Key>${key}</Key></Contents>`).join("")}</ListBucketResult>`;
          socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
        },
      },
    });
    const cwd = project(s3From().replace(String(listing.port), String(front.port)));
    const run = await fetched(cwd);
    front.stop(true);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("fetching app-20260102-100000.sql broke off");
    expect(run.stderr).not.toContain("app-20260101");
    expect(kept(cwd)).toEqual([]);
  });

  test("a dump larger than one piece arrives whole; one replaced meanwhile is passed over", async () => {
    const large = new Uint8Array(70 * 1024 * 1024).map((_, i) => (i * 7919) >> 8);
    const names = ["app-20260101-100000.sql", "app-20260102-100000.sql"];
    let pieces = 0;
    server = Bun.serve({
      port: 0,
      fetch(request) {
        if (new URL(request.url).search) return new Response(`<ListBucketResult>${names.map((name) => `<Contents><Key>myapp/${name}</Key></Contents>`).join("")}</ListBucketResult>`);
        pieces++;
        return object(request, large, request.url.endsWith(names[1]) ? String(pieces) : "same");
      },
    });
    const cwd = project(s3From());
    expect((await fetched(cwd)).stdout).toBe(`dumps/${names[0]}\n`);
    expect(pieces).toBe(2 + 3);
    expect(readFileSync(join(cwd, "dumps", names[0])).equals(Buffer.from(large))).toBe(true);
    expect(kept(cwd)).toEqual([names[0]]);
  });

  test("an empty dump, one just being written, is passed over; a store without ranges works", async () => {
    s3Store({ [`myapp/${day(1)}`]: dump(), [`myapp/${day(2)}`]: new Uint8Array() });
    expect((await fetched(project(s3From()))).stdout).toBe(`dumps/${day(1)}\n`);
    server?.stop(true);
    const body = dump();
    server = Bun.serve({ port: 0, fetch: (request) => new Response(new URL(request.url).search ? `<ListBucketResult><Contents><Key>myapp/${day(3)}</Key></Contents></ListBucketResult>` : new Blob([body]).stream()) });
    expect((await fetched(project(s3From()))).stdout).toBe(`dumps/${day(3)}\n`);
  });

  test("an address that answers with something else is not an empty folder", async () => {
    server = Bun.serve({ port: 0, fetch: () => new Response("<html>Welcome</html>") });
    expect((await fetched(project(s3From()))).stderr).toContain("not a listing");
  });

  test.each([
    ["https://store.example.com/backups?sig=s3cr3t", "is a URL"],
    ['{ azure: { container: "https://store.example.com/backups?sig=s3cr3t", sasSecret: sas } }', "belong in a secret"],
    ['{ azure: { container: "http://store.example.com/backups", sasSecret: sas } }', "must start with https://"],
    ['{ s3: { endpoint: "http://store.example.com", bucket: b, accessKeySecret: key-id } }', "no s3.secretKeySecret"],
    ['{ s3: { endpoint: "http://store.example.com", bucket: b, accessKeySecret: key-id, secretKeySecret: key-secret, folder: x } }', "unknown s3.folder"],
    ["{ ftp: {} }", "either s3 or azure"],
  ])("refuses %s", async (from, message) => {
    const run = await fetched(project(from));
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(message);
  });

  test("secret checked says the dump source uses its secrets", async () => {
    s3Store({});
    const run = await wannabe(project(s3From()), ["secret", "checked"]);
    expect(run.stdout).toContain("key-secret\tfrom WANNABE_SECRET_KEY_SECRET\tused by: prod/database.yaml dumps");
  });
});
