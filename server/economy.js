// Compatibility facade for existing API consumers and tests.
import { randomUUID } from 'node:crypto';
import { createEconomy } from '../core/economy.js';
export { DomainError } from '../core/economy.js';
export const { seedState, present, mutate } = createEconomy({
  now: () => new Date().toISOString(),
  id: randomUUID,
});
