"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export default function Navbar() {
    const path = usePathname();

    return (
        <nav className="nav">
            <Link href="/" aria-current={path === "/" ? "page" : undefined}>
                Dashboard
            </Link>
            <Link href="/records" aria-current={path === "/records" ? "page" : undefined}>
                Records
            </Link>
            <Link href="/log-pickup" aria-current={path === "/log-pickup" ? "page" : undefined}>
                Log pickup
            </Link>
            <Link href="/schedule" aria-current={path === "/schedule" ? "page" : undefined}>
                Schedule
            </Link>
            <Link href="/crew" aria-current={path === "/crew" ? "page" : undefined}>
                Crew
            </Link>
        </nav>
    )
}
