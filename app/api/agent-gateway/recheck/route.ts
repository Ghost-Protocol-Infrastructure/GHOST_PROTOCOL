import { NextResponse } from "next/server";
import { legacyAgentDirectoryDeprecatedResponse } from "@/lib/legacy-admissions-gate";

export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  return legacyAgentDirectoryDeprecatedResponse();
}

export async function POST(): Promise<NextResponse> {
  return legacyAgentDirectoryDeprecatedResponse();
}

export async function PUT(): Promise<NextResponse> {
  return legacyAgentDirectoryDeprecatedResponse();
}

export async function PATCH(): Promise<NextResponse> {
  return legacyAgentDirectoryDeprecatedResponse();
}

export async function DELETE(): Promise<NextResponse> {
  return legacyAgentDirectoryDeprecatedResponse();
}
