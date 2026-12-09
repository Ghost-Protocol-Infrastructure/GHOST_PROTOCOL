import { NextResponse } from "next/server";
import { expressDeprecatedResponse } from "@/lib/legacy-admissions-gate";

export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  return expressDeprecatedResponse();
}

export async function POST(): Promise<NextResponse> {
  return expressDeprecatedResponse();
}
