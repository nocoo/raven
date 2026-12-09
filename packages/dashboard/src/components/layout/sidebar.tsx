"use client";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  Sidebar as BasaltSidebar,
  SidebarBrand,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarIconItem,
  SidebarItem,
  SidebarNav,
  SidebarProvider,
  SidebarToggle,
  SidebarUser,
} from "@nocoo/basalt";
import { Link } from "@nocoo/basalt/components/link";
import { useSidebar } from "@nocoo/basalt/components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nocoo/basalt/components/tooltip";
import {
  Boxes,
  Cable,
  CircleUser,
  Cpu,
  Globe,
  KeyRound,
  LayoutDashboard,
  List,
  Route,
  Settings,
  Shield,
  Wrench,
} from "@nocoo/basalt/icons";
import Image from "next/image";
import { signOut, useSession } from "next-auth/react";
import {
  type ElementType,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useState,
} from "react";
import { useAuthConfig } from "@/hooks/use-auth-config";
import { searchParamsToFilters } from "@/lib/analytics-filters";
import { useAppPathname, useAppSearchParams } from "@/lib/app-navigation";
import { monitorHref } from "@/lib/monitor";
import { APP_VERSION } from "@/lib/version";

export interface NavItem {
  href: string;
  label: string;
  icon: ElementType;
}
export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Monitor",
    items: [
      { href: "/", label: "Overview", icon: LayoutDashboard },
      { href: "/models", label: "Models", icon: Boxes },
      { href: "/keys", label: "API Keys", icon: KeyRound },
      { href: "/requests", label: "Requests", icon: List },
    ],
  },
  {
    label: "Copilot",
    items: [
      { href: "/copilot/models", label: "Models", icon: Cpu },
      { href: "/copilot/account", label: "Account", icon: CircleUser },
    ],
  },
  {
    label: "Routing",
    items: [
      { href: "/routing/upstreams", label: "Upstreams", icon: Globe },
      { href: "/routing/rules", label: "Routing Rules", icon: Route },
    ],
  },
  {
    label: "Tools",
    items: [{ href: "/settings/server-tools", label: "Server Tools", icon: Wrench }],
  },
  {
    label: "Settings",
    items: [
      { href: "/settings", label: "General", icon: Settings },
      { href: "/settings/proxy", label: "Proxy", icon: Shield },
      { href: "/connect", label: "Connect", icon: Cable },
    ],
  },
];

export const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);
const MONITOR_ROUTES = ["/", "/models", "/keys", "/requests"];
const EMPTY_PARAMS = new URLSearchParams();
const SIDEBAR_KEY = "raven:sidebar-collapsed";

const navActive = (pathname: string, href: string) =>
  href === "/" || href === "/dashboard" || href === "/settings"
    ? pathname === href
    : pathname.startsWith(href);

const resolveHref = (pathname: string, href: string, params: URLSearchParams) =>
  MONITOR_ROUTES.includes(href) && MONITOR_ROUTES.includes(pathname)
    ? monitorHref(href, searchParamsToFilters(params))
    : href;

export function PersistedSidebarProvider({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    setCollapsed(localStorage.getItem(SIDEBAR_KEY) === "true");
  }, []);
  const onCollapsedChange = useCallback((next: boolean) => {
    setCollapsed(next);
    localStorage.setItem(SIDEBAR_KEY, String(next));
  }, []);
  return (
    <SidebarProvider collapsed={collapsed} onCollapsedChange={onCollapsedChange}>
      {children}
    </SidebarProvider>
  );
}

interface SidebarProps {
  ariaLabel: string;
  variant?: "desktop" | "mobile";
  onNavigate?: () => void;
  onDismiss?: () => void;
}

function NavContent({
  pathname,
  railCollapsed,
  searchParams,
  variant,
  onNavigate,
}: {
  pathname: string;
  railCollapsed: boolean;
  searchParams: URLSearchParams;
  variant?: SidebarProps["variant"] | undefined;
  onNavigate?: (() => void) | undefined;
}) {
  return (
    <SidebarNav aria-label={variant === "mobile" ? "Navigation menu" : "Main navigation"}>
      {railCollapsed
        ? ALL_NAV_ITEMS.map(({ href, label, icon: Icon }) => (
            <Tooltip key={href} delayDuration={0}>
              <TooltipTrigger asChild>
                <SidebarIconItem
                  href={resolveHref(pathname, href, searchParams)}
                  active={navActive(pathname, href)}
                  aria-label={label}
                  {...(onNavigate ? { onClick: onNavigate } : {})}
                >
                  <Icon className="size-basalt-icon-lg" aria-hidden="true" />
                </SidebarIconItem>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8}>
                {label}
              </TooltipContent>
            </Tooltip>
          ))
        : NAV_GROUPS.map((group) => (
            <SidebarGroup key={group.label} label={group.label}>
              {group.items.map(({ href, label, icon: Icon }) => (
                <SidebarItem
                  key={href}
                  href={resolveHref(pathname, href, searchParams)}
                  active={navActive(pathname, href)}
                  {...(onNavigate ? { onClick: onNavigate } : {})}
                >
                  <Icon className="size-basalt-icon-lg shrink-0" aria-hidden="true" />
                  <span className="flex-1 truncate text-left">{label}</span>
                </SidebarItem>
              ))}
            </SidebarGroup>
          ))}
    </SidebarNav>
  );
}

function NavWithParams(props: {
  pathname: string;
  railCollapsed: boolean;
  variant?: SidebarProps["variant"] | undefined;
  onNavigate?: (() => void) | undefined;
}) {
  return <NavContent {...props} searchParams={useAppSearchParams()} />;
}

function RavenSidebarBody({ variant, onNavigate, onDismiss }: Omit<SidebarProps, "ariaLabel">) {
  const pathname = useAppPathname();
  const { collapsed, peek, peeking } = useSidebar();
  const railCollapsed = collapsed && !(peek && peeking);
  const { data: session, status } = useSession();
  const { authEnabled, isLoading, hasError } = useAuthConfig();

  const showAsAuth =
    isLoading || hasError ? status === "loading" || Boolean(session?.user) : authEnabled;
  const userName = showAsAuth ? (session?.user?.name ?? "User") : "Local";
  const userEmail = showAsAuth ? (session?.user?.email ?? "") : "Local mode";
  const userImage = showAsAuth ? session?.user?.image : undefined;

  return (
    <>
      <SidebarHeader>
        <SidebarBrand
          logo={
            <Link
              href="/"
              aria-label="Home"
              className="no-underline hover:no-underline"
              {...(onNavigate ? { onClick: onNavigate } : {})}
            >
              <Image src="/logo-24.png" alt="" width={24} height={24} unoptimized />
            </Link>
          }
          name="raven"
          version={`v${APP_VERSION}`}
          action={
            variant === "mobile" ? (
              <SidebarToggle
                mode="dismiss"
                dismissLabel="Close navigation"
                {...(onDismiss ? { onDismiss } : {})}
              />
            ) : (
              <SidebarToggle expandLabel="Expand sidebar" collapseLabel="Collapse sidebar" />
            )
          }
        />
      </SidebarHeader>
      <Suspense
        fallback={
          <NavContent
            pathname={pathname}
            railCollapsed={railCollapsed}
            searchParams={EMPTY_PARAMS}
            variant={variant}
            onNavigate={onNavigate}
          />
        }
      >
        <NavWithParams
          pathname={pathname}
          railCollapsed={railCollapsed}
          variant={variant}
          onNavigate={onNavigate}
        />
      </Suspense>
      <SidebarFooter>
        <SidebarUser
          name={userName}
          email={userEmail || undefined}
          avatar={
            <Avatar>
              {userImage ? <AvatarImage src={userImage} alt={userName} /> : null}
              <AvatarFallback>{userName[0] ?? "?"}</AvatarFallback>
            </Avatar>
          }
          tooltip={userName}
          {...(showAsAuth
            ? { onSignOut: () => signOut({ callbackUrl: "/login" }), signOutLabel: "Sign out" }
            : {})}
        />
      </SidebarFooter>
    </>
  );
}

export function Sidebar({ ariaLabel, variant = "desktop", onNavigate, onDismiss }: SidebarProps) {
  return (
    <BasaltSidebar aria-label={ariaLabel} resizable={variant !== "mobile"}>
      <RavenSidebarBody
        variant={variant}
        {...(onNavigate ? { onNavigate } : {})}
        {...(onDismiss ? { onDismiss } : {})}
      />
    </BasaltSidebar>
  );
}
