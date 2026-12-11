import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { EventEmitter } from "node:events";
import { request } from "./network.mjs";

function mockRequest(t, complete) {
  t.mock.method(https, "request", (_url, _options, response) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = (error) => { queueMicrotask(() => req.emit("error", error)); return req; };
    req.end = () => complete(req, response);
    return req;
  });
}

test("connection resets keep their error code and explain remote failure", async (t) => {
  mockRequest(t, (req) => queueMicrotask(() => req.emit("error", Object.assign(Error("read ECONNRESET"), { code: "ECONNRESET" }))));
  await assert.rejects(request("https://1.1.1.1/"), (error) => error.code === "ECONNRESET" && /remote service reset.*local library/.test(error.message));
});

test("an unconnected request is bounded by an absolute deadline", async (t) => {
  mockRequest(t, () => {});
  await assert.rejects(request("https://1.1.1.1/", { timeoutMs: 10 }), (error) => error.code === "ETIMEDOUT" && /did not respond in time/.test(error.message));
});

test("successful response completes and cancels its deadline", async (t) => {
  mockRequest(t, (_req, response) => queueMicrotask(() => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { "content-type": "application/json" };
    response(res);
    res.emit("data", Buffer.from('{"ok":true}'));
    res.emit("end");
  }));
  const result = await request("https://1.1.1.1/", { timeoutMs: 100 });
  assert.deepEqual(JSON.parse(result.bytes.toString()), { ok: true });
});
