"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  findEndpointDefinitions,
  getEndpointAtPosition,
  scopedEndpointKey,
} = require("../out/goToEndpointDefinition/endpointIndex");

test("recognizes the first string argument of supported functions", () => {
  const text = [
    'useEndpoint("user/v1/login");',
    'fetchEndpoint( "post/v1/list", { method: "GET" });',
  ].join("\n");

  assert.equal(
    getEndpointAtPosition(text, text.indexOf("user/v1/login") + 3)?.endpoint,
    "user/v1/login",
  );
  assert.equal(
    getEndpointAtPosition(text, text.indexOf("post/v1/list") + 3)?.endpoint,
    "post/v1/list",
  );
  assert.equal(
    getEndpointAtPosition(text, text.indexOf('"user/v1/login"'))?.endpoint,
    "user/v1/login",
  );
});

test("uses the entire string literal as the clickable range", () => {
  const text = 'useEndpoint("operation-position/listToUser")';
  const result = getEndpointAtPosition(text, text.indexOf("listToUser"));

  assert.deepEqual(result, {
    endpoint: "operation-position/listToUser",
    start: text.indexOf('"'),
    end: text.lastIndexOf('"') + 1,
  });
});

test("ignores other functions, later arguments, and interpolated templates", () => {
  const samples = [
    'request("user/v1/login")',
    'useEndpoint(options, "user/v1/login")',
    "useEndpoint(`user/${id}`)",
  ];

  for (const text of samples) {
    assert.equal(
      getEndpointAtPosition(text, text.indexOf("user/") + 2),
      undefined,
    );
  }
});

test("finds quoted endpoint property definitions", () => {
  const text = `
    export interface UserEndpoints {
      "user/v1/login": { POST: {} };
      "user/v1/profile"?: { GET: {} };
      "notAnEndpoint": {};
    }
  `;

  assert.deepEqual(
    findEndpointDefinitions(text).map(({ endpoint }) => endpoint),
    ["user/v1/login", "user/v1/profile"],
  );
});

test("scopes the same endpoint path to its workspace folder", () => {
  assert.notEqual(
    scopedEndpointKey("file:///project-a", "user/v1/login"),
    scopedEndpointKey("file:///project-b", "user/v1/login"),
  );
});
