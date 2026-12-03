import type { DetailedHTMLProps, HTMLAttributes } from "react";

type SacPickupScheduleAttributes = DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
  src?: string;
  sections?: string;
  theme?: "auto" | "light" | "dark";
  day?: string;
  heading?: string;
  "max-lifts-per-day"?: string;
  "storage-key"?: string;
  "save-url"?: string;
  "stream-labels"?: string;
  readonly?: string;
  /** Page for on-call requests: adds "+ Add event" and "Request a pickup" links to the on-call section. */
  "oncall-href"?: string;
};

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "sac-pickup-schedule": SacPickupScheduleAttributes;
    }
  }
}
