import type { Request, Response, NextFunction } from 'express'

/** Express middleware: log request details */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now()

  res.on('finish', () => {
    const duration = Date.now() - start
    const ip = req.ip || req.socket.remoteAddress || 'unknown'
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path} ${res.statusCode} ${duration}ms ${ip}`)
  })

  next()
}
