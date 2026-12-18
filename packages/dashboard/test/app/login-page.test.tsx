// @vitest-environment jsdom
import { ThemeProvider, TooltipProvider } from "@nocoo/basalt";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LoginPage from "@/app/login/page";

const replaceMock = vi.fn();
const searchParamsGetMock = vi.fn<(key: string) => string | null>(() => null);
const signInMock = vi.fn();
const useAuthConfigMock = vi.fn(() => ({
  authEnabled: true,
  isLoading: false,
  hasError: false,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock }),
  useSearchParams: () => ({ get: searchParamsGetMock }),
}));

vi.mock("next-auth/react", () => ({
  signIn: (...args: unknown[]) => signInMock(...args),
}));

vi.mock("@/hooks/use-auth-config", () => ({
  useAuthConfig: () => useAuthConfigMock(),
}));

function renderLogin() {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <LoginPage />
      </TooltipProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  replaceMock.mockReset();
  searchParamsGetMock.mockReset().mockReturnValue(null);
  signInMock.mockReset();
  useAuthConfigMock.mockReset().mockReturnValue({
    authEnabled: true,
    isLoading: false,
    hasError: false,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LoginPage", () => {
  it("renders Basalt LoginBadge with raven branding, deterministic badgeId, and Google provider action", () => {
    const { container } = renderLogin();

    expect(container.querySelector('[data-slot="login-screen"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="login-badge"]')).not.toBeNull();
    expect(screen.getByText("proxy")).toBeTruthy();
    expect(screen.getByText("v0.0.0")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "GitHub Copilot Proxy" })).toBeTruthy();
    expect(screen.getByText("Sign in to access the dashboard")).toBeTruthy();
    expect(screen.getByText("Authenticated Access")).toBeTruthy();

    const googleButton = screen.getByRole("button", { name: "Sign in with Google" });
    fireEvent.click(googleButton);
    expect(signInMock).toHaveBeenCalledWith("google", { callbackUrl: "/" });
  });

  it("renders AccessDenied error inside LoginBadge alert banner", () => {
    searchParamsGetMock.mockReturnValue("AccessDenied");
    renderLogin();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Access denied. Your account is not authorized.");
  });

  it("renders generic error inside LoginBadge alert banner", () => {
    searchParamsGetMock.mockReturnValue("OAuthSignin");
    renderLogin();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Sign in failed. Please try again.");
  });

  it("redirects to root when auth is disabled", () => {
    useAuthConfigMock.mockReturnValue({
      authEnabled: false,
      isLoading: false,
      hasError: false,
    });
    renderLogin();

    expect(replaceMock).toHaveBeenCalledWith("/");
    expect(screen.getByRole("status", { name: "Redirecting" })).toBeTruthy();
  });
});
