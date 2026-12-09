import type { Request } from 'express';
import type { RequestOrigin } from '../activity-log/activity-log.service.js';

/** Request IP and browser, for the activity log and sessions. */
export function originOf(req: Request): RequestOrigin {
  return {
    ip: req.ip,
    userAgent: req.get('user-agent')?.slice(0, 300),
  };
}
