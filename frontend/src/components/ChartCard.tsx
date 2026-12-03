import { ReactNode } from "react";

type ChartCardProps = {
  title: string;
  subtitle: string;
  right?: ReactNode;
  wide?: boolean;
  /** Anchor id, so a link can jump to this card. */
  id?: string;
  children: ReactNode;
};

export default function ChartCard({ title, subtitle, right, wide, id, children }: ChartCardProps) {
    return (
        <section id={id} className={wide ? "card wide" : "card"}>
            <div className="card-h">
                <div>
                    <h2>{title}</h2>
                    <p>{subtitle}</p>
                </div>
                {right}
            </div>
            {children}
        </section>
    );
}
