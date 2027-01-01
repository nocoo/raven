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
  SidebarItem,
  SidebarNav,
  SidebarToggle,
  SidebarUser,
} from "@nocoo/basalt";
import { Link } from "@nocoo/basalt/components/link";
import {
  Boxes,
  Cable,
  CircleUser,
  Cpu,
  KeyRound,
  LayoutDashboard,
  List,
  Network,
  Settings,
  Shield,
  Wrench,
} from "@nocoo/basalt/icons";
import Image from "next/image";
import { signOut, useSession } from "next-auth/react";
import { type ElementType, Suspense } from "react";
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
    label: "Edge",
    items: [{ href: "/edge", label: "Edge Router", icon: Network }],
  },
  {
    label: "Copilot",
    items: [
      { href: "/copilot/models", label: "Models", icon: Cpu },
      { href: "/copilot/account", label: "Account", icon: CircleUser },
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
export const SIDEBAR_KEY = "raven:sidebar-collapsed";

const navActive = (pathname: string, href: string) =>
  href === "/" || href === "/dashboard" || href === "/settings"
    ? pathname === href
    : pathname.startsWith(href);

const resolveHref = (pathname: string, href: string, params: URLSearchParams) =>
  MONITOR_ROUTES.includes(href) && MONITOR_ROUTES.includes(pathname)
    ? monitorHref(href, searchParamsToFilters(params))
    : href;

interface SidebarProps {
  ariaLabel: string;
  variant?: "desktop" | "mobile";
  onNavigate?: () => void;
  onDismiss?: () => void;
}

function NavContent({
  pathname,
  searchParams,
  variant,
  onNavigate,
}: {
  pathname: string;
  searchParams: URLSearchParams;
  variant?: SidebarProps["variant"] | undefined;
  onNavigate?: (() => void) | undefined;
}) {
  return (
    <SidebarNav aria-label={variant === "mobile" ? "Navigation menu" : "Main navigation"}>
      {NAV_GROUPS.map((group) => (
        <SidebarGroup key={group.label} label={group.label}>
          {group.items.map(({ href, label, icon: Icon }) => (
            <SidebarItem
              key={href}
              href={resolveHref(pathname, href, searchParams)}
              active={navActive(pathname, href)}
              icon={<Icon className="size-basalt-icon-lg" aria-hidden="true" />}
              label={label}
              {...(onNavigate ? { onClick: onNavigate } : {})}
            />
          ))}
        </SidebarGroup>
      ))}
    </SidebarNav>
  );
}

function NavWithParams(props: {
  pathname: string;
  variant?: SidebarProps["variant"] | undefined;
  onNavigate?: (() => void) | undefined;
}) {
  return <NavContent {...props} searchParams={useAppSearchParams()} />;
}

function RavenSidebarBody({ variant, onNavigate, onDismiss }: Omit<SidebarProps, "ariaLabel">) {
  const pathname = useAppPathname();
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
            searchParams={EMPTY_PARAMS}
            variant={variant}
            onNavigate={onNavigate}
          />
        }
      >
        <NavWithParams pathname={pathname} variant={variant} onNavigate={onNavigate} />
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
