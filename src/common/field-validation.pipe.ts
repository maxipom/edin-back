import {
  BadRequestException,
  StandardSchemaValidationPipe,
} from '@nestjs/common';

/**
 * Validation pipe whose 400 lists the failing fields with their code:
 * { code: "VALIDATION", fields: { email: "INVALID_EMAIL", roleIds: "REQUIRED" } }
 * so the front end can show each message next to its field.
 */
export const fieldValidationPipe = new StandardSchemaValidationPipe({
  exceptionFactory: (issues) => {
    const fields: Record<string, string> = {};
    for (const issue of issues) {
      const first = issue.path?.[0];
      const key =
        typeof first === 'object' && first !== null ? first.key : first;
      const name = key === undefined ? '_' : String(key);
      fields[name] ??= issue.message;
    }
    return new BadRequestException({
      statusCode: 400,
      code: 'VALIDATION',
      fields,
    });
  },
});
