import { join } from "node:path";
import { chromium, expect, type Locator, type Page } from "@playwright/test";

export type CatalogFixtureResponse = "error";

interface BrowserOptions {
  dashboardUrl: string;
  proxyUrl: string;
  artifacts: string;
  inspect: () => { catalogCalls: number; generationCalls: number };
  nextCatalogResponse: (kind: CatalogFixtureResponse) => void;
}

export async function runDashboardBrowser(options: BrowserOptions) {
  const { dashboardUrl, proxyUrl, artifacts, inspect } = options;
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

  try {
    // 1. Settings history retention + sidebar has no Routing section
    await page.goto(`${dashboardUrl}/settings`);
    await expect(page.getByRole("link", { name: "Upstreams", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Routing Rules", exact: true })).toHaveCount(0);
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
    checkpoint("General saves every retention choice and sidebar omits Routing");

    // 2. Copilot Models page & explicit catalog refresh (error + recovery)
    await page.goto(`${dashboardUrl}/copilot/models`);
    expect(inspect()).toEqual({ catalogCalls: 0, generationCalls: 0 });
    await expect(page.getByText("gpt-5.6-sol", { exact: true })).toBeVisible();

    options.nextCatalogResponse("error");
    const errRefresh = page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/copilot/models/refresh") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    expect((await errRefresh).status()).toBe(503);
    expect(inspect().catalogCalls).toBe(1);

    const okRefresh = page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/copilot/models/refresh") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    expect((await okRefresh).status()).toBe(200);
    await expect(page.getByText("claude-sonnet-4", { exact: true })).toBeVisible();
    await expect(page.getByText("NEW", { exact: true }).first()).toBeVisible();
    expect(inspect().catalogCalls).toBe(2);
    checkpoint("Copilot Models refreshes cached catalog cleanly and highlights new models");

    // 3. Connect API keys (no rule_id / no auto) + real HTTP proxy auth
    await page.goto(`${dashboardUrl}/connect`);
    await page.getByRole("button", { name: "Create Key", exact: true }).click();
    await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill("Browser acceptance");
    const created = page.waitForResponse(
      (res) => res.url().endsWith("/api/keys") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const client = (await (await created).json()) as { id: string; key: string };
    expect("rule_id" in client).toBe(false);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    checkpoint("Connect creates an API key without routing rule bindings");

    const chatRes = await fetch(`${proxyUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${client.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "claude-sonnet-4",
        messages: [{ role: "user", content: "ping" }],
      }),
    });
    expect(chatRes.status).toBe(200);
    expect(((await chatRes.json()) as { model: string }).model).toBe("claude-sonnet-4");
    expect(inspect().generationCalls).toBe(1);
    expect(
      (await fetch(`${proxyUrl}/api/keys`, { headers: { authorization: `Bearer ${client.key}` } }))
        .status,
    ).toBe(401);
    checkpoint("real HTTP key authentication and client/management key separation");

    // 4. IP policy & on-demand lookup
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

    // 5. Requests persistence + local time + simplified Execution detail drawer
    await page.goto(`${dashboardUrl}/requests`);
    const requestRow = page.getByRole("row").filter({ hasText: "claude-sonnet-4" }).first();
    const instant = await requestRow.locator("time").getAttribute("datetime");
    const localTime = new Date(Date.parse(instant!) + 8 * 3_600_000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    await expect(requestRow.locator("time")).toHaveText(localTime);
    await requestRow.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Execution");
    await expect(dialog).toContainText("copilot-openai-direct");
    await expect(dialog.getByRole("region", { name: "Routing details" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    checkpoint("Requests displays persisted execution details and browser-local timestamps");

    // 6. Proxy settings page renders without custom provider overrides
    await page.goto(`${dashboardUrl}/settings/proxy`);
    await expect(page.getByText("Copilot proxy policy", { exact: true })).toBeVisible();
    await expect(page.getByText("Custom providers connect directly")).toHaveCount(0);
    checkpoint("Settings Proxy renders Copilot SOCKS5 policy without custom providers");

    // 7. Edge Router page renders read-only notice cleanly in proxy mode
    await page.goto(`${dashboardUrl}/edge`);
    await expect(page.getByText("Raven Edge is disabled in proxy mode")).toBeVisible();
    checkpoint("Edge Router renders proxy-mode read-only banner without errors");

    // 8. Live logs dock via BFF SSE bridge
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
