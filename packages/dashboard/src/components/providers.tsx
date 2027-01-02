"use client";

import { LinkProvider, ThemeProvider, Toaster, TooltipProvider } from "@nocoo/basalt";
import Link from "next/link";
import type { AnchorHTMLAttributes, ComponentPropsWithoutRef, ReactNode } from "react";
import { SessionProvider } from "next-auth/react";
import { LogDockProvider } from "@/components/logs/log-dock-context";

type AppLinkProps = Omit<ComponentPropsWithoutRef<typeof Link>, "href"> & {
  href: string;
};

function AppLink({ href, className, children, ...props }: AppLinkProps) {
  if (/^(https?:|\/\/|mailto:|tel:)/.test(href)) {
    return (
      <a href={href} className={className} {...(props as AnchorHTMLAttributes<HTMLAnchorElement>)}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={className} {...props}>
      {children}
    </Link>
  );
}

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <LinkProvider render={AppLink}>
        <TooltipProvider>
          <SessionProvider>
            <LogDockProvider>
              <Toaster />
              {children}
            </LogDockProvider>
          </SessionProvider>
        </TooltipProvider>
      </LinkProvider>
    </ThemeProvider>
  );
}
