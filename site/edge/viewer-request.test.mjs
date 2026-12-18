import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const file = new URL("./viewer-request.js", import.meta.url);
// The file has no exports: CloudFront calls its top-level handler.
const handler = vm.runInNewContext(`${readFileSync(file, "utf8")}\nhandler`, {});

function request(uri) {
  return {
    method: "GET",
    uri,
    querystring: { v: { value: "1" } },
    headers: { host: { value: "maelstrom.sminn.ee" } },
    cookies: {},
  };
}

function rewrite(uri) {
  return handler({ version: "1.0", request: request(uri) }).uri;
}

test("a URI that ends in / gets index.html", () => {
  assert.equal(rewrite("/"), "/index.html");
  assert.equal(rewrite("/changelog/"), "/changelog/index.html");
});

test("a last segment with no . gets /index.html", () => {
  assert.equal(rewrite("/changelog"), "/changelog/index.html");
  assert.equal(rewrite("/guide/v1.2/notes"), "/guide/v1.2/notes/index.html");
});

test("a file passes unchanged", () => {
  for (const uri of ["/404.html", "/favicon.ico", "/assets/x-abc.css"]) {
    assert.equal(rewrite(uri), uri);
  }
});

test("the other fields of the request pass unchanged", () => {
  const out = handler({ version: "1.0", request: request("/changelog") });
  const { uri, ...rest } = out;
  const { uri: _, ...expected } = request("/changelog");
  assert.equal(uri, "/changelog/index.html");
  assert.deepEqual(rest, expected);
});

test("the file fits CloudFront's 10 KB limit and defines handler", () => {
  assert.ok(statSync(file).size <= 10240);
  assert.equal(typeof handler, "function");
});
