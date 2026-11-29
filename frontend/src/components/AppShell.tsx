"use client";

import { type ReactNode } from "react";
import { usePathname } from "next/navigation";
import AuthGate from "./AuthGate";
import Navbar from "./Navbar";
import FilterBar from "./FilterBar";
import { DashboardDataProvider } from "./DashboardDataProvider";

export default function AppShell({ children }: { children: ReactNode }) {
    const pathname = usePathname();
    if (pathname === "/log-pickup") return children;

    return <AuthGate>
        <Navbar />
        <DashboardDataProvider>
            <FilterBar />
            {children}
        </DashboardDataProvider>
    </AuthGate>;
}
