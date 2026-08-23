import type { Metadata } from "next";
import { SessionBootstrap } from "@/components/session-bootstrap";

export const metadata: Metadata = {
  title: "Codex Trajectory",
  description: "A local, streaming trajectory viewer for Codex rollout files.",
};

export default function Home() {
  return <SessionBootstrap />;
}
