import { env } from '@/config/env';
import type { Payments } from '../../ports/payments';
import { simulatedPayments } from './simulated';
import { stripePayments } from './stripe';

export const payments = (): Payments => (env().PAYMENTS_PROVIDER === 'stripe' ? stripePayments() : simulatedPayments);
