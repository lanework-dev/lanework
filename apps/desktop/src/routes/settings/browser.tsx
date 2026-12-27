import { createFileRoute } from "@tanstack/react-router";
import { BrowserSection } from "#/components/features/settings/browser-section";
export const Route = createFileRoute("/settings/browser")({
  component: BrowserSection,
});
