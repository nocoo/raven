import { chromium, expect, type Locator, type Page } from "@playwright/test";
import { join } from "node:path";

export type CatalogFixtureResponse = "wrong-shape" | "non-json" | "slug-catalog";

interface BrowserOptions {
  dashboardUrl: string;
  receiverUrl: string;
  proxyUrl: string;
  artifacts: string;
  inspect: () => { catalogCalls: number; generationCalls: number };
  nextCatalogResponse: (kind: CatalogFixtureResponse) => void;
}

export async function runRoutingBrowser(options: BrowserOptions) {
  const { dashboardUrl, receiverUrl, proxyUrl, artifacts, inspect } = options;
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    timezoneId: "Asia/Shanghai",
    colorScheme: "light",
    serviceWorkers: "block",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  const errors: string[] = [];
  const blocked: string[] = [];
  const checks: string[] = [];
  page.on("pageerror", (error) => errors.push(`${page.url()}: ${error.message}`));
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === dashboardUrl) return route.continue();
    blocked.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  await context.addInitScript(() => localStorage.setItem("raven-setup-dismissed", "true"));

  const checkpoint = (name: string) => {
    checks.push(name);
    console.info(`浏览器验收通过：${name}`);
  };
  const shot = (name: string) => page.screenshot({ path: join(artifacts, `${name}.png`) });
  const select = async (scope: Page | Locator, label: string, value: string) => {
    await scope.getByRole("combobox", { name: label, exact: true }).click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  const save = async (path: string, method: string) => {
    const card = page.getByRole("region", {
      name: path.startsWith("/api/upstreams") ? "Upstream configuration" : "Rule configuration",
      exact: true,
    });
    const pending = page.waitForResponse(
      (res) => res.url().includes(path) && res.request().method() === method,
    );
    await card.getByRole("button", { name: "Save changes", exact: true }).click();
    const res = await pending;
    expect(res.ok()).toBe(true);
    await expect(card.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled();
    if (path.startsWith("/api/upstreams")) {
      await expect(card.getByRole("status")).toContainText("Upstream saved.");
    } else {
      await expect(
        page.locator("[data-sonner-toast]").filter({ hasText: "Rule saved." }).last(),
      ).toBeVisible();
    }
    return res.json();
  };

  try {
    // 1. Settings history retention
    await page.goto(`${dashboardUrl}/settings`);
    const retention = page.getByRole("combobox", { name: "History retention", exact: true });
    await expect(retention).toHaveText("30 days");
    for (const days of [7, 14, 60, 90, 30]) {
      const saved = page.waitForResponse(
        (res) => res.url().endsWith("/api/settings") && res.request().method() === "PUT",
      );
      await select(page, "History retention", `${days} days`);
      const res = await saved;
      expect(res.ok()).toBe(true);
      expect((await res.json()).history_retention_days).toBe(days);
      await expect(retention).toHaveText(`${days} days`);
    }
    await page.reload();
    await expect(retention).toHaveText("30 days");
    checkpoint("General saves every retention choice and preserves it after reload");

    // 2. Upstreams draft, CRUD, manual IDs, catalog refresh/errors & diagnostics
    await page.goto(`${dashboardUrl}/routing/upstreams`);
    expect(inspect()).toEqual({ catalogCalls: 0, generationCalls: 0 });
    const upstreamDir = page.getByRole("navigation", { name: "Upstreams", exact: true });
    await page.getByRole("button", { name: "New upstream", exact: true }).click();
    await page.getByLabel("Upstream name", { exact: true }).fill("Discarded provider");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(upstreamDir.getByText("Draft", { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "New upstream", exact: true }).click();
    await page.getByLabel("Upstream name", { exact: true }).fill("Research provider");
    await select(page, "Native API format", "OpenAI Chat Completions");
    await page.getByLabel("Base URL", { exact: true }).fill(`${receiverUrl}/v1`);
    await page.getByLabel("API key", { exact: true }).fill("fixture-provider");
    const upstream = (await save("/api/upstreams", "POST")) as { id: string };
    expect(inspect()).toEqual({ catalogCalls: 0, generationCalls: 0 });
    checkpoint("upstream drafts are visible, discardable and cache-only");

    await page.getByRole("tab", { name: "Models", exact: true }).click();
    await page.getByRole("button", { name: "Manual model IDs", exact: true }).click();
    await page.getByLabel("Manual model IDs", { exact: true }).fill("Manual.Raw-ID");
    await save(`/api/upstreams/${upstream.id}`, "PUT");
    await page.getByRole("button", { name: "Refresh models", exact: true }).click();
    await expect(
      page.getByRole("list", { name: "Fetched models" }).getByText("fixture-fast", { exact: true }),
    ).toBeVisible();
    expect(inspect().catalogCalls).toBe(1);
    await page.getByLabel("Test model", { exact: true }).fill("fixture-fast");
    await page.getByLabel("Test model", { exact: true }).press("Tab");
    await page.getByRole("button", { name: "Send one test", exact: true }).click();
    await expect(page.getByText("Received pong", { exact: true })).toBeVisible();
    expect(inspect().generationCalls).toBe(1);
    checkpoint("manual models survive refresh; diagnostic sends exactly once");

    const upstreamCard = page.getByRole("region", { name: "Upstream configuration", exact: true });
    for (const failure of ["wrong-shape", "non-json"] as const) {
      options.nextCatalogResponse(failure);
      const pending = page.waitForResponse(
        (res) =>
          res.url().endsWith(`/api/upstreams/${upstream.id}/models/refresh`) &&
          res.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Refresh models", exact: true }).click();
      expect((await pending).status()).toBe(503);
      const banner = upstreamCard.getByRole("alert");
      await expect(banner).toContainText("Model refresh failed");
      await banner.getByRole("button", { name: "Response details", exact: true }).click();
      const body = banner.getByRole("region", { name: "Response body", exact: true });
      await expect(body).toContainText("[REDACTED]");
      await expect(body).not.toContainText("fixture-provider");
    }
    options.nextCatalogResponse("slug-catalog");
    await page.getByRole("button", { name: "Refresh models", exact: true }).click();
    await expect(page.getByRole("list", { name: "Fetched models" })).toContainText("fixture-smart");
    checkpoint("discovery failures redact secrets and preserve cached models");

    // 3. Quota UTC persistence
    await page.getByRole("tab", { name: "Quota", exact: true }).click();
    await page.getByLabel("Enable shared token quota", { exact: true }).click();
    await page.getByLabel("1× token allowance", { exact: true }).fill("1000000");
    await page.getByText("Every day", { exact: true }).click();
    await page.getByRole("button", { name: "Add period", exact: true }).click();
    await select(page, "Start time", "09:00");
    await select(page, "End time", "17:00");
    await page.getByLabel("Token multiplier", { exact: true }).fill("2");
    const limited = await save(`/api/upstreams/${upstream.id}`, "PUT");
    expect(limited.quota).toMatchObject({
      limit_tokens: 1000000,
      window_minutes: 300,
      mode: "daily",
      multipliers: [{ start_minute: 60, end_minute: 540, multiplier: 2 }],
    });
    checkpoint("local quota timetable persists UTC and five-hour window");

    // 4. Routing rules CRUD, reorder, overnight weekly schedule & unsaved guard
    await page.goto(`${dashboardUrl}/routing/rules`);
    await page.getByRole("button", { name: "New rule", exact: true }).click();
    await page.getByLabel("Rule name", { exact: true }).fill("Follow the sun");
    const chain = page.getByRole("region", { name: "Default chain", exact: true });
    await select(chain, "Upstream 1", "Research provider");
    await chain.getByLabel("Model 1", { exact: true }).fill("Manual.Raw-ID");
    await chain.getByRole("button", { name: "Add quota candidate", exact: true }).click();
    await select(chain, "Upstream 1", "Research provider");
    await chain.getByLabel("Model 1", { exact: true }).fill("fixture-fast");
    await chain.getByRole("button", { name: "Move target 1 down", exact: true }).click();
    await expect(chain.getByLabel("Model 1", { exact: true })).toHaveValue("Manual.Raw-ID");
    await chain.getByRole("button", { name: "Move target 1", exact: true }).press("Alt+ArrowDown");
    await expect(chain.getByLabel("Model 1", { exact: true })).toHaveValue("fixture-fast");

    await page.getByRole("tab", { name: "Protocol", exact: true }).click();
    await page.getByRole("switch", { name: "Allow protocol conversion" }).click();
    await page.getByRole("tab", { name: "Schedule", exact: true }).click();
    await page.getByText("Weekly", { exact: true }).click();
    await page.getByRole("button", { name: "Add period", exact: true }).click();
    await select(page, "Start time", "23:30");
    await select(page, "End time", "01:00");
    await page.getByRole("button", { name: "Copy day", exact: true }).click();
    await page.getByRole("dialog").getByLabel("Saturday", { exact: true }).click();
    await page.getByRole("dialog").getByLabel("Sunday", { exact: true }).click();
    await page.getByRole("button", { name: "Apply copy", exact: true }).click();
    const rule = (await save("/api/routing-rules", "POST")) as {
      id: string;
      periods: { id: string; start_minute: number; end_minute: number }[];
    };
    expect(rule.periods.map((p) => [p.start_minute, p.end_minute])).toEqual([
      [930, 1020],
      [8130, 8220],
      [9570, 9660],
    ]);
    checkpoint("rule reorder and overnight weekly periods persist correct UTC intervals");

    await page.getByLabel("Rule name").fill("Unsaved draft");
    await page
      .getByRole("navigation", { name: "Routing rules", exact: true })
      .getByRole("button", { name: /GitHub Copilot/ })
      .click();
    await expect(page.getByRole("alertdialog")).toContainText("Discard unsaved changes?");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(page.getByLabel("Rule name")).toHaveValue("Follow the sun");

    // 5. Connect key creation, binding & live proxy HTTP auth + IP policies
    await page.goto(`${dashboardUrl}/connect`);
    await page.getByRole("button", { name: "Create Key", exact: true }).click();
    await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill("Browser acceptance");
    await select(page.getByRole("dialog"), "Routing rule", "Follow the sun");
    const created = page.waitForResponse(
      (res) => res.url().endsWith("/api/keys") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const client = (await (await created).json()) as { id: string; key: string; rule_id: string };
    expect(client.rule_id).toBe(rule.id);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    checkpoint("Connect creates and binds a key to the routing rule");

    for (const model of ["auto", "Manual.Exact-ID"]) {
      const res = await fetch(`${proxyUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${client.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }] }),
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { model: string }).model).toBe(
        model === "auto" ? "fixture-fast" : model,
      );
    }
    expect(
      (await fetch(`${proxyUrl}/api/keys`, { headers: { authorization: `Bearer ${client.key}` } }))
        .status,
    ).toBe(401);
    checkpoint("real HTTP key authentication, auto selection, explicit IDs and key separation");

    // 6. IP policy & on-demand lookup
    await page.getByRole("button", { name: "IP access", exact: true }).click();
    await page.getByRole("switch").click();
    await page.getByLabel("Allowed IPs and networks").fill("2001:db8:123::/48");
    await page.getByRole("button", { name: "Save policy", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const ipReq = (ip: string) =>
      fetch(`${proxyUrl}/v1/models`, {
        headers: { authorization: `Bearer ${client.key}`, "x-forwarded-for": ip },
      });
    expect((await ipReq("2001:db8:123::1")).status).toBe(403);
    await page.getByRole("link", { name: "IP activity", exact: true }).click();
    await page.getByRole("button", { name: "Global IP access" }).click();
    await page.getByText("Trusted reverse proxies", { exact: true }).click();
    await page.getByLabel("Proxy addresses and networks").fill("127.0.0.1\n::1");
    await page.getByRole("button", { name: "Save policy", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await ipReq("2001:db8:123::1")).status).toBe(200);
    expect((await ipReq("2001:db8:124::1")).status).toBe(403);
    await page.getByRole("button", { name: "IP access", exact: true }).click();
    await page.getByRole("switch", { name: "Whitelist only" }).click();
    await page.getByRole("button", { name: "Save policy", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await ipReq("1.1.1.1")).status).toBe(200);
    await page.reload();
    await page.getByRole("button").filter({ hasText: "1.1.1.1" }).click();
    await page.getByRole("button", { name: "Look up location" }).click();
    await expect(page.getByRole("dialog")).toContainText("Fixture country");
    checkpoint("key IP policies, IPv6 trusted proxy forwarding and on-demand lookup");

    // 7. Requests persistence + local time + detail drawer
    await page.goto(`${dashboardUrl}/requests`);
    const requestRow = page.getByRole("row").filter({ hasText: "Manual.Exact-ID" }).first();
    const instant = await requestRow.locator("time").getAttribute("datetime");
    const localTime = new Date(Date.parse(instant!) + 8 * 3_600_000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    await expect(requestRow.locator("time")).toHaveText(localTime);
    await requestRow.click();
    await expect(page.getByRole("region", { name: "Routing details" })).toContainText(
      "Research provider",
    );
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    checkpoint("Requests displays persisted routing and browser-local timestamps");

    // 8. 409 conflict & single-attempt failed diagnostic
    await page.goto(`${dashboardUrl}/routing/upstreams`);
    await upstreamDir.getByRole("button", { name: /Research provider/ }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByRole("button", { name: "Delete upstream", exact: true }).click();
    await expect(upstreamCard.getByRole("alert")).toContainText("Follow the sun");
    await page.getByRole("tab", { name: "Models", exact: true }).click();
    const genBefore = inspect().generationCalls;
    await page.getByLabel("Test model", { exact: true }).fill("fixture-fail");
    await page.getByLabel("Test model", { exact: true }).press("Tab");
    await page.getByRole("button", { name: "Send one test", exact: true }).click();
    await expect(upstreamCard.getByRole("alert")).toContainText("Model test failed");
    expect(inspect().generationCalls).toBe(genBefore + 1);
    checkpoint("409 reference conflicts and single-attempt failed diagnostics");

    // 9. Live logs dock via BFF SSE bridge
    await page.getByRole("button", { name: "Open live logs", exact: true }).click();
    const dock = page.getByRole("complementary", { name: "Live logs dock" });
    await expect(dock).toBeVisible();
    await dock.getByRole("button", { name: "Close logs dock", exact: true }).click();
    await shot("acceptance-complete");
    checkpoint("live logs dock opens via BFF SSE bridge with zero page errors");

    expect(errors).toEqual([]);
    expect(blocked).toEqual([]);
    return { checks, errors, blocked, viewport: [1440, 1100], timezone: "Asia/Shanghai" };
  } catch (error) {
    console.error(JSON.stringify({ url: page.url(), errors, blocked }));
    await shot("failure");
    throw error;
  } finally {
    await browser.close();
  }
}
