import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript sources (and Prisma's generated client
  // uses `.ts` import specifiers), so Next must compile them.
  transpilePackages: ['@clipmik/core', '@clipmik/db', '@clipmik/queue'],
  // Native/driver packages stay as runtime requires on the server.
  serverExternalPackages: ['bullmq', 'ioredis', 'pg', '@prisma/adapter-pg', '@prisma/client'],
  poweredByHeader: false,
};

export default nextConfig;
