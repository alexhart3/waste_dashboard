import type { Delta } from "@/lib/kpis";

type KpiCardProps = {
    label: string;
    value: string;
    unit?: string;
    sub: string;
    color: string;
    /** Change from the previous period, e.g. "+12 vs October". */
    change?: Delta;
}

export default function KpiCard({ label, value, unit, sub, color, change }: KpiCardProps) {
    return (
        <div className="kpi">
            <span className="lbl">
                <i className="dot" style={{ background: color }}></i>
                {label}
            </span>
            <span className="v">
                {value}
                {unit && <small>{unit}</small>}
            </span>
            <span className="sub">{sub}</span>
            {change && <span className={`kpi-change ${change.tone}`}>{change.text}</span>}
        </div>
    );
}