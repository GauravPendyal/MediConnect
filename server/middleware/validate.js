/**
 * Centralized Zod validation middleware and sanitization helpers
 */

/**
 * Validate request body, query, or params against a Zod schema.
 */
export function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || 'Validation failed',
        errors: parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    req.body = parsed.data;
    next();
  };
}

export function validateQuery(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || 'Invalid query parameters',
        errors: parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    req.validatedQuery = parsed.data;
    next();
  };
}

export function validateParamId(paramName = 'id') {
  return (req, res, next) => {
    const value = req.params[paramName];
    if (!value || typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) {
      return res.status(400).json({
        success: false,
        message: `Invalid ${paramName} parameter`,
      });
    }
    next();
  };
}

/**
 * Escape user-supplied strings before building MongoDB RegExp queries (prevents ReDoS).
 */
export function escapeRegex(input) {
  if (typeof input !== 'string') return '';
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
