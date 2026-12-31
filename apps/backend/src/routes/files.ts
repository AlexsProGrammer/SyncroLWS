/** GET /files/:hash — download a file the caller holds. Supports `Range`. */
import { Router } from 'express';
import { canReadFile, sendFile } from '../files';
import { asyncHandler } from '../http';

export const filesRouter = Router();

filesRouter.get(
  '/:hash',
  asyncHandler(async (req, res) => {
    const hash = String(req.params['hash']);
    // Unknown and foreign files get the same answer.
    if (!(await canReadFile(req.auth!, hash))) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    await sendFile(req, res, hash, hash);
  }),
);
