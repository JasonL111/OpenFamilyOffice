import type { Role } from "@fo/shared";

// Navigation mirrors the server policy. Each endpoint enforces its own grants.
export function canVisit(path: string, role: Role) {
  if (path === "/" || path === "/sessions") return true;
  if (path === "/documents") return role !== "VIEWER";
  return role === "OWNER" || role === "ADMIN";
}
