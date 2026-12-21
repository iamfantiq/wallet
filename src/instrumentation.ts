/** Refuses to start with a half-configured feature instead of failing on the first customer. */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') (await import('./config/env')).env();
}
