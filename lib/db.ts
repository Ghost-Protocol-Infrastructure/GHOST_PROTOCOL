import { PrismaClient } from "@prisma/client";
import { bootstrapPostgresEnv, getPrismaClientDatasourceOptions } from "./postgres-env";

const postgresEnv = bootstrapPostgresEnv();

declare global {
  var prismaGlobal: PrismaClient | undefined;
}

export const prisma =
  globalThis.prismaGlobal ??
  new PrismaClient({
    ...getPrismaClientDatasourceOptions(postgresEnv),
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalThis.prismaGlobal = prisma;
