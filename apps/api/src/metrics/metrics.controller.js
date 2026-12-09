/**
 * @file metrics.controller.js
 * @description HTTP controller for DispatchIQ platform metrics.
 *
 * The controller is intentionally thin. It delegates all reporting and
 * aggregation logic to the metrics service and is responsible only for
 * translating the service result into the standard API response contract.
 */

import { HTTP_STATUS } from '@dispatchiq/shared';

import { asyncHandler } from '../utils/async-handler.js';
import { getPlatformMetrics } from './metrics.service.js';
import { formatPrometheusMetrics } from './prometheus-formatter.js';

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

/**
 * Returns a platform-wide operational metrics snapshot.
 *
 * @type {import('express').RequestHandler}
 */
export const getPlatformMetricsController = asyncHandler(async (req, res) => {
  const metrics = await getPlatformMetrics();

  return res.status(HTTP_STATUS.OK).json({
    success: true,
    data: metrics,
  });
});

/**
 * Returns platform-wide operational metrics formatted for Prometheus scraping.
 *
 * @type {import('express').RequestHandler}
 */
export const getPrometheusMetricsController = asyncHandler(async (_req, res) => {
  const metrics = await getPlatformMetrics();
  const body = formatPrometheusMetrics(metrics);

  res.setHeader('Content-Type', PROMETHEUS_CONTENT_TYPE);
  return res.status(HTTP_STATUS.OK).send(body);
});
