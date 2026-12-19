import { afterEach } from "bun:test";
import { createRequire } from "node:module";

interface JsdomModule {
  JSDOM: new (html: string, options: { url: string }) => { window: typeof globalThis & Window };
}

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as JsdomModule;

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
});
const domWindow = dom.window;

const PRESERVED_GLOBALS = new Set<PropertyKey>([
  "fetch",
  "Request",
  "Response",
  "Headers",
  "FormData",
  "URL",
  "URLSearchParams",
  "AbortController",
  "AbortSignal",
  "TextEncoder",
  "TextDecoder",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "WebSocket",
  "crypto",
  "structuredClone",
  "queueMicrotask",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "performance",
  "Buffer",
  "Bun",
]);

Object.defineProperty(globalThis, "window", {
  value: domWindow,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "document", {
  value: domWindow.document,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "navigator", {
  value: domWindow.navigator,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "self", { value: domWindow, configurable: true, writable: true });

for (const key of Reflect.ownKeys(domWindow)) {
  if (PRESERVED_GLOBALS.has(key) || key in globalThis) continue;
  const descriptor = Object.getOwnPropertyDescriptor(domWindow, key);
  if (!descriptor) continue;
  try {
    Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
  } catch {
    // Ignore non-configurable runtime globals.
  }
}

Object.defineProperty(domWindow.document, "visibilityState", {
  configurable: true,
  get: () => "visible",
});

Object.defineProperty(domWindow, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
domWindow.ResizeObserver = ResizeObserverStub;
Object.defineProperty(globalThis, "ResizeObserver", {
  value: ResizeObserverStub,
  configurable: true,
  writable: true,
});

const { cleanup } = await import("@testing-library/react");

afterEach(async () => {
  const active = document.activeElement;
  if (active && typeof (active as HTMLElement).blur === "function") {
    (active as HTMLElement).blur();
  }
  cleanup();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const focusTarget = document.createElement("button");
  document.body.append(focusTarget);
  focusTarget.focus();
  focusTarget.blur();
  focusTarget.remove();
});
