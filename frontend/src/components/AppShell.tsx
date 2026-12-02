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
    const needsCollectionData = pathname === "/" || pathname === "/records";

    return <AuthGate>
        <Navbar />
        {needsCollectionData ? <DashboardDataProvider>
            <FilterBar />
            {children}
        </DashboardDataProvider> : children}
    </AuthGate>;
}
