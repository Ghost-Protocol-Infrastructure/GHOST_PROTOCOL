import { NextResponse } from "next/server";
import { legacyAgentDirectoryDeprecatedResponse } from "@/lib/legacy-admissions-gate";

export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  return legacyAgentDirectoryDeprecatedResponse();
}
