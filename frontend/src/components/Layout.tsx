import { useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  Ticket,
  Zap,
  Rocket,
  Bot,
  PenLine,
  Search,
  FolderGit2,
  ChevronLeft,
  ChevronRight,
  LogOut,
  LayoutDashboard,
  GitPullRequest,
  Network,
} from "lucide-react";
import { clearToken, getStoredUser } from "../api";
import { cn } from "../lib/utils";

const NAV = [
  { label: "Dashboard",    href: "/",             Icon: LayoutDashboard },
  { label: "Issues",       href: "/tickets",      Icon: Ticket          },
  { label: "Pull Requests",href: "/prs",          Icon: GitPullRequest  },
  { label: "Agent Queue",  href: "/agent-queue",  Icon: Bot             },
  { label: "Deployments",  href: "/deployments",  Icon: Rocket          },
  { label: "Projects",     href: "/projects",     Icon: FolderGit2      },
  { label: "Mind Map",     href: "/mind-map",     Icon: Network         },
  { label: "Signals",      href: "/signals",      Icon: Zap             },
  { label: "Capture",      href: "/capture",      Icon: PenLine         },
  { label: "Search",       href: "/search",       Icon: Search          },
];

export default function Layout({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const user = getStoredUser();
  const navigate = useNavigate();

  return (
    <div className="flex h-screen bg-zinc-50 overflow-hidden">
      {/* Sidebar */}
      <aside
        className={cn(
          "flex flex-col bg-zinc-900 text-zinc-200 transition-all duration-200 shrink-0",
          collapsed ? "w-14" : "w-52"
        )}
      >
        {/* Logo + collapse toggle */}
        <div className="flex items-center justify-between px-3 py-4 border-b border-zinc-800">
          {!collapsed && (
            <span className="font-bold text-white text-sm tracking-wide">VA</span>
          )}
          <button
            onClick={() => setCollapsed((c) => !c)}
            className={cn(
              "p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-white transition-colors",
              collapsed && "mx-auto"
            )}
          >
            {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
        </div>

        {/* Nav items */}
        <nav className="flex-1 py-3 space-y-0.5 px-2 overflow-hidden">
          {NAV.map(({ label, href, Icon }) => (
            <NavLink
              key={href}
              to={href}
              end={href === "/"}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-3 px-2 py-2 rounded-lg text-sm transition-colors",
                  isActive
                    ? "bg-zinc-700 text-white"
                    : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                )
              }
              title={collapsed ? label : undefined}
            >
              <Icon size={16} className="shrink-0" />
              {!collapsed && <span className="truncate">{label}</span>}
            </NavLink>
          ))}
        </nav>

        {/* User + logout */}
        <div className="border-t border-zinc-800 px-2 py-3 space-y-0.5">
          {!collapsed && user && (
            <p className="px-2 pb-1 text-xs text-zinc-500 truncate">{user.email}</p>
          )}
          <button
            onClick={() => { clearToken(); navigate("/login"); }}
            className={cn(
              "flex items-center gap-3 w-full px-2 py-2 rounded-lg text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 transition-colors",
              collapsed && "justify-center"
            )}
            title={collapsed ? "Log out" : undefined}
          >
            <LogOut size={16} className="shrink-0" />
            {!collapsed && <span>Log out</span>}
          </button>
        </div>
      </aside>

      {/* Main content */}
      <main className="flex-1 overflow-hidden flex flex-col min-w-0">
        {children}
      </main>
    </div>
  );
}
