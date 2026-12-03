# blog

The blog application and its MCP server. Built in milestones 1 to 3.

One Next.js app with a web page and a REST API at `/api/posts`, both thin layers over one posts module (`lib/posts`). Posts are stored as a single JSON file behind a small storage interface (`lib/storage`): a local file in development, Vercel Blob in production later. An MCP endpoint at `/api/mcp` comes in a later milestone.

## Run

Requires Node.js 22.12 or newer.

```bash
cd blog
npm install
npm run dev
```

Open http://localhost:3000. Posts are saved to `blog/data/posts.json` (ignored by Git); delete that file to start again.

## Test and check

```bash
npm test           # Vitest, runs once
npm run lint       # ESLint
npm run typecheck  # generates Next.js route types, then tsc --noEmit
npm run build      # production build
```

## Try the API

With `npm run dev` running:

```bash
# create a post (201)
curl -i -X POST http://localhost:3000/api/posts \
  -H 'Content-Type: application/json' \
  -d '{"title":"Hello MCP","content":"# First post\n\nWritten through the **REST API**.","tags":["mcp","intro"]}'

# list all posts, newest first
curl http://localhost:3000/api/posts

# search title, content and tags (case-insensitive)
curl 'http://localhost:3000/api/posts?q=mcp'

# get, update and delete one post (use an id from the responses above)
curl http://localhost:3000/api/posts/<id>
curl -X PATCH http://localhost:3000/api/posts/<id> \
  -H 'Content-Type: application/json' -d '{"tags":["mcp"]}'
curl -i -X DELETE http://localhost:3000/api/posts/<id>
```

| Method and path            | Success                | Errors                                |
| -------------------------- | ---------------------- | ------------------------------------- |
| `GET /api/posts`           | 200, all posts         |                                       |
| `GET /api/posts?q=term`    | 200, matching posts    |                                       |
| `POST /api/posts`          | 201, the created post  | 400 invalid input or JSON             |
| `GET /api/posts/:id`       | 200, the post          | 404                                   |
| `PATCH /api/posts/:id`     | 200, the updated post  | 400 invalid input or JSON, 404        |
| `DELETE /api/posts/:id`    | 204                    | 404                                   |

A post body takes `title` (required, 1 to 200 characters), `content` (required, Markdown) and `tags` (optional list of non-empty strings). A `PATCH` takes any of those fields. Errors come back as `{ "error": "..." }`.

Refresh http://localhost:3000 after creating a post to see it listed.
