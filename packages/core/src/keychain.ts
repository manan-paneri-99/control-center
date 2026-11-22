import { execFileSync } from "node:child_process";

const ACCOUNT = "jarvis";

export function readSecret(service: string): string | undefined {
  try {
    return execFileSync("security", ["find-generic-password", "-a", ACCOUNT, "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

export function saveSecret(service: string, value: string): void {
  execFileSync("security", [
    "add-generic-password",
    "-U",
    "-a",
    ACCOUNT,
    "-s",
    service,
    "-w",
    value,
  ]);
}
