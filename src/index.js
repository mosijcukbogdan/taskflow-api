
import { handleApi } from './d1-api.js'

const ALLOWED_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:5175',
  'http://127.0.0.1:5175',
  'http://localhost:5176',
  'http://127.0.0.1:5176'
])

const STATUSES = ['todo', 'in_progress', 'done']
const PRIORITIES = ['low', 'medium', 'high']

function createHeaders(origin) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
    'Access-Control-Allow-Methods':
      'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  })

  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin)
  }

  return headers
}

function jsonResponse(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers
  })
}

async function handleStats(request, env, headers) {
  if (request.method !== 'GET') {
    return jsonResponse(
      { error: 'Method not allowed' },
      405,
      headers
    )
  }

  const result = await env.DB.prepare(
    'SELECT status, COUNT(*) AS count FROM tasks GROUP BY status'
  ).all()

  const totalResult = await env.DB.prepare(
    'SELECT COUNT(*) AS total FROM tasks'
  ).first()

  const statuses = {
    todo: 0,
    in_progress: 0,
    done: 0
  }

  for (const row of result.results) {
    statuses[row.status] = row.count
  }

  return jsonResponse(
    {
      total: totalResult.total,
      statuses
    },
    200,
    headers
  )
}

async function handleValidation(request, env, headers) {
  if (request.method !== 'POST') {
    return jsonResponse(
      { error: 'Method not allowed' },
      405,
      headers
    )
  }

  if (
    !request.headers
      .get('Content-Type')
      ?.includes('application/json')
  ) {
    return jsonResponse(
      { error: 'Expected application/json' },
      415,
      headers
    )
  }

  let body

  try {
    body = await request.json()
  } catch {
    return jsonResponse(
      { error: 'Bad Request', message: 'Некоректний JSON.' },
      400,
      headers
    )
  }

  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body)
  ) {
    return jsonResponse(
      { error: 'Expected JSON object' },
      400,
      headers
    )
  }

  const errors = {}

  const title =
    typeof body.title === 'string'
      ? body.title.trim()
      : ''

  const description =
    typeof body.description === 'string'
      ? body.description.trim()
      : ''

  const status =
    body.status === 'progress'
      ? 'in_progress'
      : body.status ?? 'todo'

  const priority = body.priority ?? 'medium'
  const projectId = body.projectId ?? null

  if (title.length < 1 || title.length > 150) {
    errors.title = 'Назва повинна містити від 1 до 150 символів.'
  }

  if (
    typeof body.description !== 'undefined' &&
    typeof body.description !== 'string'
  ) {
    errors.description = 'Опис повинен бути текстом.'
  } else if (description.length > 2000) {
    errors.description = 'Опис занадто довгий.'
  }

  if (!STATUSES.includes(status)) {
    errors.status = 'Недопустимий статус.'
  }

  if (!PRIORITIES.includes(priority)) {
    errors.priority = 'Недопустимий пріоритет.'
  }

  if (
    projectId !== null &&
    (typeof projectId !== 'string' || !projectId.trim())
  ) {
    errors.projectId = 'Некоректний ідентифікатор проєкту.'
  } else if (projectId !== null) {
    const project = await env.DB.prepare(
      'SELECT id FROM projects WHERE id = ?'
    ).bind(projectId).first()

    if (!project) {
      errors.projectId = 'Проєкт не знайдено.'
    }
  }

  if (Object.keys(errors).length > 0) {
    return jsonResponse(
      {
        error: 'Validation Error',
        fields: errors
      },
      422,
      headers
    )
  }

  return jsonResponse(
    {
      valid: true,
      normalized: {
        title,
        description,
        status,
        priority,
        projectId
      },
      message: 'Дані перевірено без збереження.'
    },
    200,
    headers
  )
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, '') || '/'

    // Основні CRUD-маршрути обробляє d1-api.js
    if (
      path !== '/api/stats' &&
      path !== '/api/tasks/validate'
    ) {
      return handleApi(request, env)
    }

    const origin = request.headers.get('Origin')
    const headers = createHeaders(origin)

    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse(
        { error: 'Origin not allowed' },
        403,
        headers
      )
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers
      })
    }

    if (!env.DB) {
      return jsonResponse(
        { error: 'D1 binding DB is missing' },
        500,
        headers
      )
    }

    try {
      if (path === '/api/stats') {
        return await handleStats(request, env, headers)
      }

      return await handleValidation(request, env, headers)
    } catch (error) {
      console.error(error)

      return jsonResponse(
        { error: 'Internal server error' },
        500,
        headers
      )
    }
  }
}
