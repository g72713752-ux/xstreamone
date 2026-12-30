export function buildOpenApi(origin = 'http://localhost:4321') {
  const summary = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      year: { type: 'integer', nullable: true },
      genres: { type: 'array', items: { type: 'string' } },
      runtime: { type: 'integer', description: 'Runtime in seconds' },
      rating: { type: 'number', nullable: true },
      downloads: { type: 'integer' },
      poster: { type: 'string' },
      backdrop: { type: 'string' },
      sourceCount: { type: 'integer' },
      hasSubtitles: { type: 'boolean' },
      license: { type: 'string' },
    },
  };
  return {
    openapi: '3.1.0',
    info: {
      title: 'Reelhaven API',
      version: '1.0.0',
      description:
        'A free REST API for the Reelhaven catalogue of public-domain and Creative Commons films sourced from the Internet Archive. Supports catalogue browsing, search, filtering, related titles, proxied adaptive-free video streams with HTTP range requests, poster art and WebVTT subtitles.',
      license: { name: 'MIT' },
    },
    servers: [{ url: `${origin}/api/v1` }],
    tags: [
      { name: 'Catalogue' },
      { name: 'Playback' },
      { name: 'Metadata' },
      { name: 'System' },
    ],
    paths: {
      '/health': {
        get: {
          tags: ['System'],
          summary: 'Service health',
          responses: {
            200: {
              description: 'Service is healthy',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      ok: { type: 'boolean' },
                      name: { type: 'string' },
                      version: { type: 'string' },
                      movies: { type: 'integer' },
                      uptimeSec: { type: 'integer' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/movies': {
        get: {
          tags: ['Catalogue'],
          summary: 'List, search and filter movies',
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Full-text search across title, director, genres and synopsis' },
            { name: 'genre', in: 'query', schema: { type: 'string' }, description: 'Exact genre name, case-insensitive (e.g. Film Noir)' },
            { name: 'year', in: 'query', schema: { type: 'integer' }, description: 'Exact release year' },
            { name: 'decade', in: 'query', schema: { type: 'string' }, description: 'Decade, e.g. 1950' },
            { name: 'minRating', in: 'query', schema: { type: 'number' }, description: 'Minimum audience rating (0–5)' },
            { name: 'maxRuntime', in: 'query', schema: { type: 'integer' }, description: 'Maximum runtime in seconds' },
            { name: 'sort', in: 'query', schema: { type: 'string', enum: ['popular', 'rating', 'newest', 'oldest', 'title', 'runtime', 'relevance', 'random'] }, description: 'Sort order (default popular, or relevance when q is present)' },
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 24, maximum: 60 } },
          ],
          responses: {
            200: {
              description: 'Paginated movie list',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      page: { type: 'integer' },
                      limit: { type: 'integer' },
                      total: { type: 'integer' },
                      totalPages: { type: 'integer' },
                      hasMore: { type: 'boolean' },
                      sort: { type: 'string' },
                      items: { type: 'array', items: summary },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/movies/{id}': {
        get: {
          tags: ['Catalogue'],
          summary: 'Full movie details with sources, subtitles and related titles',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            200: { description: 'Movie detail' },
            404: { description: 'Movie not found' },
          },
        },
      },
      '/movies/{id}/related': {
        get: {
          tags: ['Catalogue'],
          summary: 'Related movies by genre, director and era',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 8, maximum: 24 } },
          ],
          responses: { 200: { description: 'Related movies' }, 404: { description: 'Movie not found' } },
        },
      },
      '/movies/{id}/stream': {
        get: {
          tags: ['Playback'],
          summary: 'Stream a movie source through a same-origin proxy with HTTP Range support',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'source', in: 'query', schema: { type: 'integer', default: 0 }, description: 'Index in movie.sources' },
            { name: 'Range', in: 'header', schema: { type: 'string' }, description: 'Standard HTTP byte range, e.g. bytes=0-1048575' },
          ],
          responses: {
            200: { description: 'Full video stream (video/mp4)' },
            206: { description: 'Partial content' },
            404: { description: 'Movie or source not found' },
            502: { description: 'Upstream archive unavailable' },
          },
        },
      },
      '/movies/{id}/poster': {
        get: {
          tags: ['Playback'],
          summary: 'Poster artwork for a movie (proxied archive image or generated SVG art)',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'Image (JPEG/PNG or SVG fallback)' }, 404: { description: 'Movie not found' } },
        },
      },
      '/movies/{id}/subtitles/{index}.vtt': {
        get: {
          tags: ['Playback'],
          summary: 'WebVTT subtitles converted from the archive source',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'index', in: 'path', required: true, schema: { type: 'integer' } },
          ],
          responses: {
            200: { description: 'WebVTT document', content: { 'text/vtt': { schema: { type: 'string' } } } },
            404: { description: 'Subtitle not found' },
          },
        },
      },
      '/search': {
        get: {
          tags: ['Catalogue'],
          summary: 'Quick search (shorthand for /movies?q=)',
          parameters: [
            { name: 'q', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 24, maximum: 60 } },
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          ],
          responses: { 200: { description: 'Matching movies' } },
        },
      },
      '/genres': {
        get: {
          tags: ['Metadata'],
          summary: 'All genres with title counts',
          responses: { 200: { description: '{ genres: [{ name, count }] }' } },
        },
      },
      '/years': {
        get: {
          tags: ['Metadata'],
          summary: 'All release years with counts (descending)',
          responses: { 200: { description: '{ years: [{ year, count }] }' } },
        },
      },
      '/collections': {
        get: {
          tags: ['Catalogue'],
          summary: 'Curated rows: trending, top rated, newest and genre shelves',
          responses: { 200: { description: '{ collections: [...] }' } },
        },
      },
      '/home': {
        get: {
          tags: ['Catalogue'],
          summary: 'Everything the home page needs in one request',
          responses: { 200: { description: '{ featured, collections, genres, stats }' } },
        },
      },
      '/random': {
        get: {
          tags: ['Catalogue'],
          summary: 'One random movie',
          responses: { 200: { description: 'Movie summary with id and urls' } },
        },
      },
      '/stats': {
        get: {
          tags: ['Metadata'],
          summary: 'Catalogue statistics and license breakdown',
          responses: { 200: { description: 'Catalogue stats' } },
        },
      },
      '/openapi.json': {
        get: {
          tags: ['System'],
          summary: 'This OpenAPI document',
          responses: { 200: { description: 'OpenAPI 3.1 JSON' } },
        },
      },
    },
  };
}
