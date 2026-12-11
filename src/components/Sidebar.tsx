"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileText, FilePenLine, LayoutDashboard, Users, Settings, Sparkles, UserCircle, Building2, LogOut, CreditCard, RefreshCw, Database, FileCheck, Globe, Layers, UserPlus, Headset, ScanSearch, Hammer, GitBranch, FileClock, ExternalLink, Activity, Menu, X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { User } from "@/lib/auth";
import { logoutAction } from "@/app/auth-actions";

type MenuItem = {
  name: string;
  href: string;
  icon: LucideIcon;
  children?: MenuItem[];
};

const menuItems: MenuItem[] = [
  { name: "Dashboard", href: "/", icon: LayoutDashboard },
  { name: "SEDA Applications", href: "/seda", icon: FileCheck },
  { name: "Invoices", href: "/invoices", icon: FileText },
  { name: "Edit Requests", href: "/invoice-edit-requests", icon: FilePenLine },
  { name: "Invoice Audit", href: "https://ee-invoice-history-production.up.railway.app/", icon: FileClock },
  { name: "Engineering", href: "/engineering-v2", icon: Hammer }, // V2 replaces legacy
  { name: "Payments", href: "/payments", icon: CreditCard },
  { name: "Customers", href: "/customers", icon: Users },
  { name: "Referrals", href: "/referrals", icon: UserPlus },
  { name: "Catalog", href: "/catalog", icon: Layers },
  {
    name: "Users",
    href: "/users",
    icon: UserCircle,
    children: [
      { name: "Outsource Management", href: "/users/outsource-management", icon: GitBranch },
      { name: "Department Management", href: "/users/department-management", icon: Building2 },
    ],
  },
  { name: "Activity Log", href: "/activity", icon: Activity },
  { name: "Manage Company", href: "/manage-company", icon: Building2 },
  { name: "Customer Service", href: "/customer-service", icon: Headset },
  { name: "Sync Center", href: "/sync", icon: RefreshCw },
  { name: "Schema Manager", href: "/schema-manager", icon: Database },
  { name: "Live DB Inspector", href: "/db-inspector", icon: ScanSearch },
  { name: "API Doc", href: "/api-doc", icon: Globe },
  { name: "Settings", href: "/settings", icon: Settings },
];

interface SidebarProps {
  user: User | null;
  pendingEditRequestsCount?: number;
}

export function Sidebar({ user, pendingEditRequestsCount = 0 }: SidebarProps) {
  const pathname = usePathname();
  // Below lg the sidebar is a drawer; close it whenever the route changes.
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const userTags = (user?.tags || []).map(t => t.toLowerCase());
  const isOwner = user?.role === 'owner' || user?.isAdmin === true;

  const filteredMenuItems = menuItems.filter(item => {
    if (isOwner) return true;

    switch (item.href) {
      case '/seda':
      case '/invoices':
      case '/invoice-edit-requests':
      case 'https://ee-invoice-history-production.up.railway.app/':
        return userTags.includes('admin') || userTags.includes('finance');
      case '/engineering':
      case '/engineering-v2':
        return userTags.includes('admin') || userTags.includes('finance') || userTags.includes('engineer');
      case '/payments':
        return userTags.includes('finance');
      case '/catalog':
        return userTags.includes('inventory');
      case '/users':
      case '/customers':
      case '/referrals':
      case '/manage-company':
      case '/customer-service':
      case '/sync':
      case '/schema-manager':
      case '/db-inspector':
      case '/api-doc':
        return userTags.includes('admin');
      default:
        return true; // Dashboard, Settings, etc.
    }
  });

  return (
    <>
    {/* Mobile top bar: opens the drawer */}
    <header className="lg:hidden fixed inset-x-0 top-0 h-14 z-40 bg-white border-b border-secondary-200 flex items-center gap-3 px-4">
      <button
        type="button"
        onClick={() => setMobileOpen(true)}
        aria-label="Open navigation"
        className="p-2 -ml-2 rounded-lg text-secondary-700 hover:bg-secondary-100"
      >
        <Menu className="h-5 w-5" />
      </button>
      <span className="text-base font-bold text-secondary-900 tracking-tight">EE Admin</span>
    </header>

    {/* Mobile backdrop */}
    {mobileOpen && (
      <div
        className="lg:hidden fixed inset-0 z-40 bg-black/40"
        onClick={() => setMobileOpen(false)}
        aria-hidden="true"
      />
    )}

    <aside className={`fixed inset-y-0 left-0 w-64 max-w-[85vw] bg-white border-r border-secondary-200 flex flex-col shadow-elevation-md z-50 transition-transform duration-200 ${mobileOpen ? "translate-x-0" : "-translate-x-full"} lg:translate-x-0`}>
      {/* Logo Section */}
      <div className="h-20 flex items-center px-6 border-b border-secondary-200 bg-gradient-to-r from-primary-600 to-primary-700">
        <div className="flex items-center gap-2.5">
          <div className="p-2 bg-white/20 rounded-lg backdrop-blur-sm">
            <Sparkles className="h-5 w-5 text-white" />
          </div>
          <span className="text-xl font-bold text-white tracking-tight">EE Admin</span>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
          className="lg:hidden ml-auto p-1.5 rounded-lg text-white/80 hover:bg-white/20"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 p-4 space-y-1.5 overflow-y-auto scrollbar-hide">
        {filteredMenuItems.map((item) => {
          const Icon = item.icon;
          const isExternal = item.href.startsWith("http");
          const isActive = !isExternal && (item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`));
          return (
            <div key={item.href}>
              <Link
                href={item.href}
                target={isExternal ? "_blank" : undefined}
                rel={isExternal ? "noopener noreferrer" : undefined}
                className={cn(
                  "group flex items-center px-4 py-3 text-sm font-medium rounded-lg transition-all duration-200 relative",
                  isActive
                    ? "bg-primary-50 text-primary-700 shadow-sm"
                    : "text-secondary-600 hover:bg-secondary-50 hover:text-secondary-900"
                )}
              >
                {isActive && (
                  <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-8 bg-primary-600 rounded-r-full" />
                )}
                <Icon
                  className={cn(
                    "mr-3 h-5 w-5 transition-transform duration-200",
                    isActive ? "text-primary-600" : "text-secondary-400 group-hover:text-secondary-600"
                  )}
                />
                <span className="relative flex-1 flex items-center gap-1.5 min-w-0">
                  <span className="truncate">{item.name}</span>
                  {isExternal && (
                    <ExternalLink className="h-3.5 w-3.5 opacity-50 group-hover:opacity-100 transition-opacity shrink-0" />
                  )}
                </span>
                {item.href === "/invoice-edit-requests" && pendingEditRequestsCount > 0 && (
                  <span className="ml-auto px-2 py-0.5 text-[11px] font-bold rounded-full bg-amber-100 text-amber-800 border border-amber-200 tabular-nums shrink-0">
                    {pendingEditRequestsCount > 99 ? "99+" : pendingEditRequestsCount}
                  </span>
                )}
              </Link>

              {item.children && isActive && (
                <div className="ml-6 mt-1 space-y-1 border-l border-secondary-200 pl-3">
                  {item.children.map((child) => {
                    const ChildIcon = child.icon;
                    const childActive = pathname === child.href || pathname.startsWith(`${child.href}/`);
                    return (
                      <Link
                        key={child.href}
                        href={child.href}
                        className={cn(
                          "group flex items-center rounded-lg px-3 py-2 text-xs font-semibold transition-all duration-200",
                          childActive
                            ? "bg-primary-100 text-primary-700"
                            : "text-secondary-500 hover:bg-secondary-50 hover:text-secondary-900"
                        )}
                      >
                        <ChildIcon
                          className={cn(
                            "mr-2 h-4 w-4",
                            childActive ? "text-primary-600" : "text-secondary-400 group-hover:text-secondary-600"
                          )}
                        />
                        <span className="truncate">{child.name}</span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Footer */}
      <div className="p-4 border-t border-secondary-200 bg-secondary-50/50">
        {user && (
          <div className="px-4 py-3 mb-4 rounded-lg bg-white border border-secondary-200 shadow-sm">
            <div className="flex items-center gap-3">
              <div className="h-8 w-8 rounded-full bg-primary-100 flex items-center justify-center">
                <UserCircle className="h-5 w-5 text-primary-600" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-secondary-900 truncate">
                  {user.name}
                </p>
                <p className="text-xs text-secondary-500 truncate">
                  {user.phone}
                </p>
              </div>
            </div>
          </div>
        )}
        <form action={logoutAction}>
          <button
            type="submit"
            className="w-full flex items-center px-4 py-3 text-sm font-medium rounded-lg text-red-600 hover:bg-red-50 transition-all duration-200 mt-2"
          >
            <LogOut className="mr-3 h-5 w-5" />
            <span>Logout</span>
          </button>
        </form>
      </div>
    </aside>
    </>
  );
}
