import assert from "node:assert/strict";
import test from "node:test";
import { providerSaveRequest } from "./providerSettings.js";

const savedProvider = {
  providerId: "openai",
  endpoint: "https://first.provider.test/v1",
  credentialSource: "saved",
};

test("endpoint confirmation adds the explicit confirmation flag", () => {
  let confirmationText = "";
  const body = providerSaveRequest({
    provider: savedProvider,
    endpoint: "https://second.provider.test/v1",
    apiKey: "",
    enabled: true,
    confirmEndpointReuse: () => {
      confirmationText = "confirmed";
      return true;
    },
  });

  assert.equal(confirmationText, "confirmed");
  assert.deepEqual(body, {
    endpoint: "https://second.provider.test/v1",
    confirmEndpointChange: true,
    enabled: true,
  });
  assert.equal(Object.hasOwn(body, "apiKey"), false);
});

test("canceling endpoint confirmation returns no save request", () => {
  const body = providerSaveRequest({
    provider: savedProvider,
    endpoint: "https://second.provider.test/v1",
    apiKey: "",
    enabled: true,
    confirmEndpointReuse: () => false,
  });

  assert.equal(body, undefined);
});

test("endpoint reuse also confirms environment credentials", () => {
  const body = providerSaveRequest({
    provider: { ...savedProvider, credentialSource: "environment" },
    endpoint: "https://second.provider.test/v1",
    apiKey: "",
    enabled: true,
    confirmEndpointReuse: () => true,
  });

  assert.equal(body?.confirmEndpointChange, true);
  assert.equal(Object.hasOwn(body ?? {}, "apiKey"), false);
});

test("a newly entered key replaces the saved credential without confirmation", () => {
  let asked = false;
  const body = providerSaveRequest({
    provider: savedProvider,
    endpoint: "https://second.provider.test/v1",
    apiKey: " sk-new-key ",
    enabled: false,
    confirmEndpointReuse: () => {
      asked = true;
      return false;
    },
  });

  assert.equal(asked, false);
  assert.deepEqual(body, {
    apiKey: "sk-new-key",
    endpoint: "https://second.provider.test/v1",
    enabled: false,
  });
});

test("unchanged endpoints do not request confirmation", () => {
  let asked = false;
  const body = providerSaveRequest({
    provider: savedProvider,
    endpoint: savedProvider.endpoint,
    apiKey: "",
    enabled: true,
    confirmEndpointReuse: () => {
      asked = true;
      return false;
    },
  });

  assert.equal(asked, false);
  assert.deepEqual(body, { endpoint: savedProvider.endpoint, enabled: true });
});
