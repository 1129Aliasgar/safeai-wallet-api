import { Router } from 'express';
import { AccountController } from '../controllers/account.controller.js';
import { TransferController } from '../controllers/transfer.controller.js';
import type { LedgerRepository } from '../repositories/ledger.repository.js';

/** apiRoutes wires the wallet endpoints to their controllers. */
export function apiRoutes(repo: LedgerRepository): Router {
  const router = Router();
  const accounts = new AccountController(repo);
  const transfers = new TransferController(repo);

  router.post('/accounts', accounts.create);
  router.post('/accounts/:accountId/deposit', accounts.deposit);
  router.get('/accounts/:accountId/balance', accounts.balance);
  router.post('/transfers', transfers.transfer);

  return router;
}
