const { z } = require('zod');

/** Shared ?page=&limit= query fields (limit is capped to protect the DB). */
const paginationQuery = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

function toSkipTake({ page, limit }) {
  return { skip: (page - 1) * limit, take: limit };
}

function pageMeta({ page, limit }, total) {
  return { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

module.exports = { paginationQuery, toSkipTake, pageMeta };
