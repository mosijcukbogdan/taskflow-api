const allowedOrigins = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:5175',
  'http://127.0.0.1:5175',
  'http://localhost:5176',
  'http://127.0.0.1:5176'
])

const resources = {
  projects: ['name', 'description'],
  tasks: ['title', 'description', 'status', 'priority', 'projectId']
}

const allowedStatuses = [
  'todo',
  'in_progress',
  'done'
]

const allowedPriorities = [
  'low',
  'medium',
  'high'
]

class ApiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function textField(value, name, max, required = false) {
  if (typeof value !== 'string') {
    throw new ApiError(400, `${name}: expected string`)
  }

  const result = value.trim()

  if ((required && !result) || result.length > max) {
    throw new ApiError(400, `${name}: invalid length`)
  }

  return result
}

async function readBody(request) {
  const contentType = request.headers.get('Content-Type')

  if (!contentType?.includes('application/json')) {
    throw new ApiError(415, 'Expected application/json')
  }

  let body

  try {
    body = await request.json()
  } catch {
    throw new ApiError(400, 'Invalid JSON')
  }

  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body)
  ) {
    throw new ApiError(400, 'Expected JSON object')
  }

  return body
}

async function validate(db, resource, input) {
  const description = textField(
    input.description ?? '',
    'description',
    2000
  )

  if (resource === 'projects') {
    return {
      name: textField(input.name, 'name', 100, true),
      description
    }
  }

  const title = textField(
    input.title,
    'title',
    150,
    true
  )

  const status = input.status ?? 'todo'
  const priority = input.priority ?? 'medium'

  if (!allowedStatuses.includes(status)) {
    throw new ApiError(400, 'Invalid status')
  }

  if (!allowedPriorities.includes(priority)) {
    throw new ApiError(400, 'Invalid priority')
  }

  const projectId = input.projectId ?? null

  if (projectId !== null) {
    if (typeof projectId !== 'string' || !projectId) {
      throw new ApiError(400, 'Invalid projectId')
    }

    const project = await db
      .prepare('SELECT id FROM projects WHERE id = ?')
      .bind(projectId)
      .first()

    if (!project) {
      throw new ApiError(400, 'Project not found')
    }
  }

  return {
    title,
    description,
    status,
    priority,
    projectId
  }
}

// Отримання списку з фільтрацією та пошуком
async function getList(request, db, resource) {
  const url = new URL(request.url)

  const conditions = []
  const values = []

  if (resource === 'tasks') {
    const status = url.searchParams.get('status')

    const search = (
      url.searchParams.get('search') ??
      url.searchParams.get('q') ??
      ''
    ).trim()

    // Фільтрація за статусом
    if (status !== null) {
      if (!allowedStatuses.includes(status)) {
        throw new ApiError(400, 'Invalid status')
      }

      conditions.push('status = ?')
      values.push(status)
    }

    // Пошук за назвою завдання
    if (search) {
      if (search.length > 150) {
        throw new ApiError(400, 'Search query is too long')
      }

      conditions.push('title LIKE ?')
      values.push(`%${search}%`)
    }
  }

  let sql = `SELECT * FROM ${resource}`

  if (conditions.length > 0) {
    sql += ` WHERE ${conditions.join(' AND ')}`
  }

  sql += ' ORDER BY createdAt DESC, id DESC'

  const statement = db.prepare(sql)

  const result = values.length > 0
    ? await statement.bind(...values).all()
    : await statement.all()

  return result.results
}

async function crud(request, db, resource, id, json, headers) {
  const fields = resources[resource]
  const method = request.method

  // GET — отримати список
  if (method === 'GET' && !id) {
    const rows = await getList(request, db, resource)

    return json({ data: rows })
  }

  // GET — отримати один запис
  if (method === 'GET' && id) {
    const row = await db
      .prepare(`SELECT * FROM ${resource} WHERE id = ?`)
      .bind(id)
      .first()

    if (!row) {
      throw new ApiError(404, 'Not found')
    }

    return json({ data: row })
  }

  // POST — створити запис
  if (method === 'POST' && !id) {
    const body = await validate(
      db,
      resource,
      await readBody(request)
    )

    const now = new Date().toISOString()

    const columns = [
      'id',
      ...fields,
      'createdAt',
      'updatedAt'
    ]

    const marks = columns.map(() => '?').join(', ')
    const values = fields.map((key) => body[key])

    const row = await db
      .prepare(
        `INSERT INTO ${resource} (${columns.join(', ')})
         VALUES (${marks})
         RETURNING *`
      )
      .bind(crypto.randomUUID(), ...values, now, now)
      .first()

    return json({ data: row }, 201)
  }

  // PUT — оновити запис
  if (method === 'PUT' && id) {
    const body = await validate(
      db,
      resource,
      await readBody(request)
    )

    const assignments = fields
      .map((key) => `${key} = ?`)
      .join(', ')

    const values = fields.map((key) => body[key])

    const row = await db
      .prepare(
        `UPDATE ${resource}
         SET ${assignments}, updatedAt = ?
         WHERE id = ?
         RETURNING *`
      )
      .bind(...values, new Date().toISOString(), id)
      .first()

    if (!row) {
      throw new ApiError(404, 'Not found')
    }

    return json({ data: row })
  }

  // DELETE — видалити запис
  if (method === 'DELETE' && id) {
    const result = await db
      .prepare(`DELETE FROM ${resource} WHERE id = ?`)
      .bind(id)
      .run()

    if (!result.meta.changes) {
      throw new ApiError(404, 'Not found')
    }

    const responseHeaders = new Headers(headers)

    responseHeaders.delete('Content-Type')

    return new Response(null, {
      status: 204,
      headers: responseHeaders
    })
  }

  throw new ApiError(405, 'Method not allowed')
}

export async function handleApi(request, env) {
  const origin = request.headers.get('Origin')

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Origin'
  })

  if (allowedOrigins.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin)

    headers.set(
      'Access-Control-Allow-Methods',
      'GET, POST, PUT, DELETE, OPTIONS'
    )

    headers.set(
      'Access-Control-Allow-Headers',
      'Content-Type'
    )
  }

  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers
    })

  try {
    if (origin && !allowedOrigins.has(origin)) {
      throw new ApiError(403, 'Origin not allowed')
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers
      })
    }

    if (!env.DB) {
      throw new Error('D1 binding DB is missing')
    }

    const path = new URL(request.url).pathname

    // Перевірка підключення до D1
    if (path === '/api/health') {
      if (request.method !== 'GET') {
        throw new ApiError(405, 'Method not allowed')
      }

      await env.DB
        .prepare('SELECT 1 AS ok')
        .first()

      return json({
        status: 'ok',
        database: 'connected'
      })
    }

    // Маршрути проєктів і завдань
    const match =
      /^\/api\/(projects|tasks)(?:\/([^/]+))?\/?$/.exec(path)

    if (!match) {
      throw new ApiError(404, 'Route not found')
    }

    return await crud(
      request,
      env.DB,
      match[1],
      match[2],
      json,
      headers
    )

  } catch (error) {
    if (error instanceof ApiError) {
      return json({ error: error.message }, error.status)
    }

    console.error(error)

    return json(
      { error: 'Internal server error' },
      500
    )
  }
}