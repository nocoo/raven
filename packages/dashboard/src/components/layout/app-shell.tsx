"use client";

import { ContentIsland, SidebarDrawer, SidebarProvider } from "@nocoo/basalt";
import { AppHeader, AppHeaderMenuButton } from "@nocoo/basalt/components/app-header";
import { AppMain, AppSkipLink, AppShell as Shell } from "@nocoo/basalt/components/app-shell";
import { useEffect, useId, useRef, useState } from "react";
import { useAppPathname } from "@/lib/app-navigation";
import { LogsDock } from "@/components/logs/logs-dock";
import { SetupWizard } from "@/components/setup-wizard";
import { useIsMobile } from "@/hooks/use-mobile";
import { HeaderActions } from "./header-actions";
import { NAV_GROUPS, SIDEBAR_KEY, Sidebar } from "./sidebar";

export function AppShell({ children }: { children: React.ReactNode }) {
  const isMobile = useIsMobile();
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = useAppPathname();
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawerId = useId();
  const group = NAV_GROUPS.find((g) => g.items.some((item) => item.href === pathname));
  const item = group?.items.find((i) => i.href === pathname);
  const allBreadcrumbs = [
    ...(pathname === "/" ? [] : [{ label: "Home", href: "/" }]),
    ...(group ? [{ label: group.label }] : []),
    { label: item?.label ?? "Raven" },
  ];
  const breadcrumbs = isMobile ? allBreadcrumbs.slice(-1) : allBreadcrumbs;

  useEffect(() => {
    void pathname;
    setMobileOpen(false);
  }, [pathname]);

  if (pathname === "/login") return children;

  return (
    <Shell className="relative">
      <AppSkipLink href="#main-content">Skip to main content</AppSkipLink>

      {!isMobile && (
        <SidebarProvider storageKey={SIDEBAR_KEY}>
          <Sidebar ariaLabel="Main navigation" />
        </SidebarProvider>
      )}

      {isMobile && (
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
      )}

      <AppMain>
        <AppHeader
          density={isMobile ? "compact" : "default"}
          leading={
            isMobile ? (
              <AppHeaderMenuButton
                ref={menuButton}
                label="Open navigation"
                aria-expanded={mobileOpen}
                aria-haspopup="dialog"
                aria-controls={drawerId}
                onClick={() => setMobileOpen(true)}
              />
            ) : undefined
          }
          breadcrumbs={breadcrumbs}
          breadcrumbsLabel="Breadcrumb"
          title={undefined}
          actions={<HeaderActions />}
        />
        <div className="relative flex min-h-0 min-w-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col px-basalt-space-lg pb-basalt-space-lg md:px-basalt-layout-sm md:pb-basalt-layout-sm">
            <ContentIsland className="relative min-w-0">
              <SetupWizard />
              <div className="dashboard-page @container/page min-w-0 w-full">{children}</div>
            </ContentIsland>
          </div>
          <LogsDock />
        </div>
      </AppMain>
    </Shell>
  );
}
