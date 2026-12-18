"use client";

import { LoadingScreen } from "@nocoo/basalt/components/loading-screen";
import { LoginBadge, LoginProviderButton, LoginScreen } from "@nocoo/basalt/components/login-badge";
import { Bird } from "@nocoo/basalt/icons";
import { useRouter, useSearchParams } from "next/navigation";
import { signIn } from "next-auth/react";
import { Suspense, useEffect } from "react";
import { HeaderActions } from "@/components/layout/header-actions";
import { useAuthConfig } from "@/hooks/use-auth-config";
import { APP_VERSION } from "@/lib/version";

function LoginMark({ className = "h-10 w-10 object-contain" }: { className?: string }) {
  return (
    // biome-ignore lint/performance/noImgElement: static local logo
    <img src="/logo-80.png" alt="Raven" width={80} height={80} className={className} />
  );
}

function resolveAuthError(error: string | null | undefined): string | undefined {
  if (!error) return undefined;
  return error === "AccessDenied"
    ? "Access denied. Your account is not authorized."
    : "Sign in failed. Please try again.";
}

function LoginContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { authEnabled, isLoading, hasError } = useAuthConfig();
  const errorMessage = resolveAuthError(searchParams?.get("error"));

  useEffect(() => {
    if (!isLoading && !hasError && !authEnabled) router.replace("/");
  }, [router, isLoading, hasError, authEnabled]);

  if (isLoading) return <LoadingScreen label="Loading" mark={<LoginMark />} />;
  if (!hasError && !authEnabled) return <LoadingScreen label="Redirecting" mark={<LoginMark />} />;

  return (
    <LoginScreen
      actions={<HeaderActions />}
      footer={
        <>
          Powered by{" "}
          <a
            href="https://github.com/nocoo/raven"
            target="_blank"
            rel="noopener noreferrer"
            className="text-basalt-primary hover:text-basalt-primary/80"
          >
            raven
          </a>
        </>
      }
    >
      <LoginBadge
        brandName="raven"
        brandLogo={<Bird className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />}
        roleLabel="proxy"
        badgeId={`v${APP_VERSION}`}
        mark={<LoginMark className="size-14 object-contain" />}
        title="GitHub Copilot Proxy"
        subtitle="Sign in to access the dashboard"
        error={errorMessage}
        status="Authenticated Access"
        statusTone="success"
      >
        <LoginProviderButton
          provider="google"
          variant="secondary"
          onClick={() => signIn("google", { callbackUrl: "/" })}
        />
      </LoginBadge>
    </LoginScreen>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<LoadingScreen label="Loading" mark={<LoginMark />} />}>
      <LoginContent />
    </Suspense>
  );
}
