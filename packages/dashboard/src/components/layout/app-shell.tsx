"use client";

import { ContentIsland, SidebarDrawer, SidebarProvider } from "@nocoo/basalt";
import { AppHeader, AppHeaderMenuButton } from "@nocoo/basalt/components/app-header";
import { AppMain, AppSkipLink, AppShell as Shell } from "@nocoo/basalt/components/app-shell";
import { useEffect, useId, useRef, useState } from "react";
import { useAppPathname } from "@/lib/app-navigation";
import { LogsDock } from "@/components/logs/logs-dock";
import { SetupWizard } from "@/components/setup-wizard";
import { HeaderActions } from "./header-actions";
import { NAV_GROUPS, SIDEBAR_KEY, Sidebar } from "./sidebar";

export function AppShell({ children }: { children: React.ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = useAppPathname();
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawerId = useId();
  const group = NAV_GROUPS.find((g) => g.items.some((item) => item.href === pathname));
  const item = group?.items.find((i) => i.href === pathname);
  const breadcrumbs = [
    ...(pathname === "/" ? [] : [{ label: "Home", href: "/" }]),
    ...(group ? [{ label: group.label }] : []),
    { label: item?.label ?? "Raven" },
  ];

  useEffect(() => {
    void pathname;
    setMobileOpen(false);
  }, [pathname]);

  if (pathname === "/login") return children;

  return (
    <Shell className="relative">
      <AppSkipLink href="#main-content">Skip to main content</AppSkipLink>

      <div className="hidden md:flex">
        <SidebarProvider storageKey={SIDEBAR_KEY}>
          <Sidebar ariaLabel="Main navigation" />
        </SidebarProvider>
      </div>

      <SidebarDrawer
        id={drawerId}
        open={mobileOpen}
        onOpenChange={setMobileOpen}
        returnFocusRef={menuButton}
        title="Navigation"
        description="Browse Raven dashboard pages"
      >
        <Sidebar
          ariaLabel="Navigation menu"
          variant="mobile"
          onNavigate={() => setMobileOpen(false)}
          onDismiss={() => setMobileOpen(false)}
        />
      </SidebarDrawer>

      <AppMain>
        <AppHeader
          leading={
            <AppHeaderMenuButton
              ref={menuButton}
              className="md:hidden"
              label="Open navigation"
              aria-expanded={mobileOpen}
              aria-haspopup="dialog"
              aria-controls={drawerId}
              onClick={() => setMobileOpen(true)}
            />
          }
          breadcrumbs={breadcrumbs}
          breadcrumbsLabel="Breadcrumb"
          title={undefined}
          titleAs="span"
          actions={<HeaderActions />}
        />
        <ContentIsland className="relative min-w-0">
          <SetupWizard />
          <div className="@container/page min-w-0 w-full">{children}</div>
        </ContentIsland>
      </AppMain>

      <LogsDock />
    </Shell>
  );
}
