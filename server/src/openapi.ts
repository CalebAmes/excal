/**
 * OpenAPI 3.1 description of the API, served at GET /api/openapi.json.
 * Keep in sync with app.ts (a test checks every path here is routed).
 */

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const err = (description: string) => json(ref("Error"), description);

const boardId = { name: "id", in: "path", required: true, schema: { type: "string" }, description: "Board id" };
const fileId = { name: "fileId", in: "path", required: true, schema: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,200}$" } };
const boardReply = json({ type: "object", properties: { board: ref("BoardSummary") }, required: ["board"] }, "The board");
const notFound = err("Board (or element / file) not found");
const badRequest = err("Invalid input");
const thumbnailTypes = ["image/png", "image/webp", "image/jpeg"];

// --- share links ---
const shareToken = {
  name: "token",
  in: "path",
  required: true,
  schema: { type: "string" },
  description: "The share link's token (the part after /s/ in the link)",
};
/** The token in the path is the credential: these routes never need the server's API token. */
const noLogin: never[] = [];
const shareReply = json({ type: "object", properties: { share: ref("Share") }, required: ["share"] }, "The share link");
const deadLink = err("The link does not work: unknown, revoked or expired, or its board is in the trash (the reply does not say which)");
const viewOnly = err("The link is view-only");
const elementsReply = json(
  {
    type: "object",
    properties: {
      rev: { type: "integer" },
      name: { type: "string", description: "The board's current name (renames do not bump rev, so it is always sent)" },
      elements: { type: "array", items: ref("Element") },
      appState: { ...ref("AppState"), description: "Always without since; with since only if settings changed after rev" },
    },
    required: ["rev", "name", "elements"],
  },
  "Elements",
);
const elementsBody = {
  content: {
    "application/json": {
      schema: {
        type: "object",
        required: ["elements"],
        properties: { elements: { type: "array", items: { oneOf: [ref("Element"), ref("PartialElement")] } } },
      },
    },
  },
};
const imageReply = { description: "Image", content: { "image/*": { schema: { type: "string", format: "binary" } } } };
const fileBody = {
  content: {
    "image/*": { schema: { type: "string", format: "binary" } },
    "application/json": {
      schema: {
        type: "object",
        required: ["dataURL"],
        properties: { mimeType: { type: "string" }, dataURL: { type: "string" } },
      },
    },
  },
};
const fileReplies = {
  200: json({ type: "object", properties: { file: ref("FileInfo") } }, "Replaced an existing file"),
  201: json({ type: "object", properties: { file: ref("FileInfo") } }, "Stored a new file"),
};
const thumbnailBody = {
  required: true,
  content: Object.fromEntries(thumbnailTypes.map((t) => [t, { schema: { type: "string", format: "binary" } }])),
};
const thumbnailRev = {
  name: "rev",
  in: "query",
  schema: { type: "integer", minimum: 0 },
  description: "The board rev the picture shows. Default (and upper limit): the board's current rev.",
};

export const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Excalidraw self-host API",
    version: "1.0.0",
    description:
      "Boards, elements, images, share links and the shape library of a self-hosted Excalidraw, stored in SQLite. " +
      "See server/API.md for the rules (merge rule, partial elements, change feed, what a share link may do). " +
      "Live updates: GET /api/live?board=<id> or ?share=<token> upgrades to a WebSocket that pushes every change to the board " +
      "and relays collaborators' cursors; it is not a REST route, so it is not listed under paths (protocol: server/LIVE.md).",
  },
  servers: [{ url: "/" }],
  security: [{ bearerAuth: [] }, { cookieAuth: [] }, {}],
  paths: {
    "/api/health": {
      get: {
        summary: "Health check (never needs a token)",
        security: [],
        responses: { 200: json({ type: "object", properties: { ok: { const: true } } }, "Server is up") },
      },
    },
    "/api/openapi.json": {
      get: { summary: "This document", responses: { 200: { description: "OpenAPI 3.1 document" } } },
    },
    "/api/boards": {
      get: {
        summary: "List boards, most recently changed first",
        parameters: [{ name: "trashed", in: "query", schema: { type: "boolean" }, description: "List the trash instead" }],
        responses: {
          200: json({ type: "object", properties: { boards: { type: "array", items: ref("BoardSummary") } } }, "Boards"),
        },
      },
      post: {
        summary: "Create a board (the body of a .excalidraw file is accepted as is)",
        requestBody: { content: { "application/json": { schema: ref("CreateBoard") } } },
        responses: { 201: boardReply, 400: badRequest, 413: err("Body too large") },
      },
    },
    "/api/boards/{id}": {
      parameters: [boardId],
      get: {
        summary: "Load a board: summary, settings, elements (stacking order), file list",
        parameters: [{ name: "includeDeleted", in: "query", schema: { type: "boolean" }, description: "Also return tombstones" }],
        responses: {
          200: json(
            {
              type: "object",
              properties: {
                board: ref("BoardSummary"),
                appState: ref("AppState"),
                elements: { type: "array", items: ref("Element") },
                files: { type: "array", items: ref("FileInfo") },
              },
            },
            "The board",
          ),
          404: notFound,
        },
      },
      patch: {
        summary: "Rename and/or change board settings (appState keys are merged)",
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { name: { type: "string", minLength: 1, maxLength: 200 }, appState: ref("AppState") } },
            },
          },
        },
        responses: { 200: boardReply, 400: badRequest, 404: notFound },
      },
      delete: {
        summary: "Move to trash, or delete for good with ?permanent=true",
        parameters: [{ name: "permanent", in: "query", schema: { type: "boolean" } }],
        responses: {
          200: json(
            {
              oneOf: [
                { type: "object", properties: { board: ref("BoardSummary") }, description: "Trashed" },
                { type: "object", properties: { deleted: { const: true }, id: { type: "string" } }, description: "Permanently deleted" },
              ],
            },
            "Done",
          ),
          404: notFound,
        },
      },
    },
    "/api/boards/{id}/restore": {
      parameters: [boardId],
      post: { summary: "Take a board out of the trash", responses: { 200: boardReply, 404: notFound } },
    },
    "/api/boards/{id}/duplicate": {
      parameters: [boardId],
      post: {
        summary: "Copy a board (settings, live elements, files, thumbnail) into a new board",
        description:
          'The body is optional. Default name: "<original name> (copy)". The copy is never in the trash and keeps the source\'s rev numbers.',
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: { type: "object", properties: { name: { type: "string", minLength: 1, maxLength: 200 } } },
            },
          },
        },
        responses: { 201: json({ type: "object", properties: { board: ref("BoardSummary") }, required: ["board"] }, "The copy"), 400: badRequest, 404: notFound },
      },
    },
    "/api/boards/{id}/thumbnail": {
      parameters: [boardId],
      get: {
        summary: "The board's preview image",
        parameters: [
          {
            name: "v",
            in: "query",
            schema: { type: "string" },
            description: "Any value (e.g. thumbnailUpdatedAt). If present the reply may be cached for good (Cache-Control: immutable); otherwise it is revalidated every time (no-cache).",
          },
        ],
        responses: {
          200: {
            description: "Image",
            content: Object.fromEntries(thumbnailTypes.map((t) => [t, { schema: { type: "string", format: "binary" } }])),
          },
          404: err("Board not found, or it has no thumbnail"),
        },
      },
      put: {
        summary: "Store the board's preview image (raw bytes, at most 2 MB). Does not change the board's rev or updatedAt",
        parameters: [thumbnailRev],
        requestBody: thumbnailBody,
        responses: { 200: boardReply, 400: badRequest, 404: notFound, 413: err("Image larger than 2 MB") },
      },
      delete: {
        summary: "Remove the board's preview image",
        responses: { 200: boardReply, 404: notFound },
      },
    },
    "/api/boards/{id}/export": {
      parameters: [boardId],
      get: {
        summary: "Download as a .excalidraw file (Content-Disposition: attachment)",
        responses: {
          200: json(
            {
              type: "object",
              properties: {
                type: { const: "excalidraw" },
                version: { const: 2 },
                source: { type: "string" },
                elements: { type: "array", items: ref("Element") },
                appState: ref("AppState"),
                files: { type: "object", additionalProperties: ref("FileData") },
              },
            },
            ".excalidraw document",
          ),
          404: notFound,
        },
      },
    },
    "/api/boards/{id}/elements": {
      parameters: [boardId],
      get: {
        summary: "Live elements in stacking order, or with ?since=<rev> every change after rev (tombstones included)",
        parameters: [{ name: "since", in: "query", schema: { type: "integer", minimum: 0 } }],
        responses: { 200: elementsReply, 400: badRequest, 404: notFound },
      },
      post: {
        summary: "Create, edit or sync elements in one batch",
        description:
          "An element with a numeric version is a full element and is merged by Excalidraw's rule (higher version wins, tie: lower versionNonce wins). " +
          "An element without version is an edit (if its id exists: fields merged, version bumped) or a create (type required, defaults filled in, placed on top).",
        requestBody: elementsBody,
        responses: { 200: json(ref("BatchResult"), "What happened to each element"), 400: badRequest, 404: notFound },
      },
    },
    "/api/boards/{id}/elements/{elementId}": {
      parameters: [boardId, { name: "elementId", in: "path", required: true, schema: { type: "string" } }],
      delete: {
        summary: "Delete one element (leaves a tombstone; text inside a deleted shape goes too)",
        responses: { 200: json(ref("BatchResult"), "Deleted"), 404: notFound },
      },
    },
    "/api/boards/{id}/files": {
      parameters: [boardId],
      get: {
        summary: "List the board's images",
        responses: {
          200: json({ type: "object", properties: { files: { type: "array", items: ref("FileInfo") } } }, "Files"),
          404: notFound,
        },
      },
    },
    "/api/boards/{id}/files/{fileId}": {
      parameters: [boardId, fileId],
      get: {
        summary: "The raw image bytes",
        responses: { 200: imageReply, 404: notFound },
      },
      put: {
        summary: "Store an image (raw bytes with an image/* Content-Type, or JSON { mimeType, dataURL })",
        requestBody: fileBody,
        responses: { ...fileReplies, 400: badRequest, 404: notFound, 413: err("Body too large") },
      },
    },
    "/api/boards/{id}/shares": {
      parameters: [boardId],
      get: {
        summary: "The board's share links, newest first (owner only)",
        parameters: [
          { name: "all", in: "query", schema: { type: "boolean" }, description: "Also list revoked and expired links" },
        ],
        responses: {
          200: json({ type: "object", properties: { shares: { type: "array", items: ref("Share") } }, required: ["shares"] }, "Share links"),
          404: notFound,
        },
      },
      post: {
        summary: "Create a share link to the board (owner only)",
        description:
          "A share link lets anyone who has it open this one board without the server's API token: " +
          '"view" links can only read, "edit" links can also change elements, settings and images. The link to hand out is the server\'s address followed by the reply\'s path.',
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["access"], properties: { access: { enum: ["view", "edit"] } } },
            },
          },
        },
        responses: { 201: shareReply, 400: badRequest, 404: notFound },
      },
    },
    "/api/shares/{token}": {
      parameters: [shareToken],
      get: {
        summary: "Load the shared board through a share link: settings, elements (stacking order), file list",
        description:
          "Like GET /api/boards/{id}, without the board's id or anything else about the server. " +
          "Live elements only; files lists only the pictures of images that are on the board now.",
        security: noLogin,
        responses: {
          200: json(
            {
              type: "object",
              properties: {
                share: { type: "object", properties: { access: { enum: ["view", "edit"] } }, required: ["access"] },
                board: ref("SharedBoardInfo"),
                appState: ref("AppState"),
                elements: { type: "array", items: ref("Element") },
                files: { type: "array", items: ref("FileInfo") },
              },
              required: ["share", "board", "appState", "elements", "files"],
            },
            "The shared board",
          ),
          404: deadLink,
        },
      },
      patch: {
        summary: "Change board settings through an edit link (appState keys are merged; the name cannot be changed)",
        security: noLogin,
        requestBody: {
          content: { "application/json": { schema: { type: "object", properties: { appState: ref("AppState") } } } },
        },
        responses: {
          200: json({ type: "object", properties: { board: ref("SharedBoardInfo") }, required: ["board"] }, "The board"),
          400: badRequest,
          403: err("The link is view-only, or the body has a name (only the owner renames)"),
          404: deadLink,
        },
      },
      delete: {
        summary: "Revoke a share link (owner only). Revoking again changes nothing",
        responses: { 200: shareReply, 404: err("No such share link") },
      },
    },
    "/api/shares/{token}/elements": {
      parameters: [shareToken],
      get: {
        summary: "Elements of the shared board; same as GET /api/boards/{id}/elements",
        description:
          "With since, deleted elements are sent as skeletons: id, type, version, versionNonce, index, updated and isDeleted, " +
          "every other field a fixed neutral value. Nothing of a deleted element's content is sent through a link.",
        security: noLogin,
        parameters: [{ name: "since", in: "query", schema: { type: "integer", minimum: 0 } }],
        responses: { 200: elementsReply, 400: badRequest, 404: deadLink },
      },
      post: {
        summary: "Create, edit or sync elements through an edit link; same rules as POST /api/boards/{id}/elements",
        description:
          "Two differences: a partial element (no version) whose id belongs to a deleted element is refused with 404 and nothing is written, " +
          "and deleted elements in the reply's stale list are skeletons (see GET).",
        security: noLogin,
        requestBody: elementsBody,
        responses: {
          200: json(ref("BatchResult"), "What happened to each element"),
          400: badRequest,
          403: viewOnly,
          404: err("The link does not work, or a partial element names a deleted element"),
        },
      },
    },
    "/api/shares/{token}/files/{fileId}": {
      parameters: [shareToken, fileId],
      get: {
        summary: "The raw bytes of the picture of an image that is on the shared board now",
        security: noLogin,
        responses: { 200: imageReply, 404: err("The link does not work, or no image on the board uses such a file") },
      },
      put: {
        summary: "Store an image through an edit link; same as PUT /api/boards/{id}/files/{fileId}",
        security: noLogin,
        requestBody: fileBody,
        responses: { ...fileReplies, 400: badRequest, 403: viewOnly, 404: deadLink, 413: err("Body too large") },
      },
    },
    "/api/shares/{token}/thumbnail": {
      parameters: [shareToken],
      put: {
        summary: "Store the board's preview image through an edit link; same as PUT /api/boards/{id}/thumbnail",
        security: noLogin,
        parameters: [thumbnailRev],
        requestBody: thumbnailBody,
        responses: {
          200: json({ type: "object", properties: { ok: { const: true } }, required: ["ok"] }, "Stored"),
          400: badRequest,
          403: viewOnly,
          404: deadLink,
          413: err("Image larger than 2 MB"),
        },
      },
    },
    "/api/library": {
      get: {
        summary: "The shape library",
        responses: { 200: json(ref("Library"), "Library") },
      },
      put: {
        summary: "Replace the shape library",
        requestBody: {
          content: { "application/json": { schema: { type: "object", required: ["libraryItems"], properties: { libraryItems: { type: "array" } } } } },
        },
        responses: { 200: json(ref("Library"), "Saved"), 400: badRequest },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", description: "Only when the server has API_TOKEN set" },
      cookieAuth: { type: "apiKey", in: "cookie", name: "excalidraw_session", description: "Set by signing in at /auth/login" },
    },
    schemas: {
      Error: {
        type: "object",
        properties: {
          error: {
            type: "object",
            properties: {
              code: {
                enum: ["bad_request", "invalid_json", "unauthorized", "forbidden", "not_found", "payload_too_large", "internal_error"],
              },
              message: { type: "string" },
            },
          },
        },
      },
      BoardSummary: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
          rev: { type: "integer" },
          elementCount: { type: "integer", description: "Live (non-deleted) elements" },
          trashedAt: { type: ["string", "null"], format: "date-time" },
          thumbnailRev: {
            type: ["integer", "null"],
            description: "The board rev the stored thumbnail shows (older than rev: the picture is out of date); null: no thumbnail",
          },
          thumbnailUpdatedAt: {
            type: ["string", "null"],
            format: "date-time",
            description: "When the thumbnail was last stored; changes with every upload, so it works as the v parameter of GET …/thumbnail. null: no thumbnail",
          },
          shareCount: { type: "integer", description: "Active share links to this board (not revoked, not expired)" },
        },
      },
      SharedBoardInfo: {
        type: "object",
        description: "What a share link's visitor is told about the board (no id)",
        properties: {
          name: { type: "string" },
          updatedAt: { type: "string", format: "date-time" },
          rev: { type: "integer" },
          elementCount: { type: "integer", description: "Live (non-deleted) elements" },
        },
      },
      Share: {
        type: "object",
        description: "A share link, as its owner sees it",
        properties: {
          token: { type: "string", description: "43 URL-safe characters (32 random bytes). Whoever has it has the link's access" },
          access: { enum: ["view", "edit"] },
          createdAt: { type: "string", format: "date-time" },
          revokedAt: { type: ["string", "null"], format: "date-time", description: "null while the link has not been revoked" },
          expiresAt: { type: ["string", "null"], format: "date-time", description: "null: never expires (there is no way to set this yet)" },
          path: { type: "string", description: "The link's page in the web app: /s/<token>" },
        },
      },
      AppState: {
        type: "object",
        description: "Stored board settings; other keys are ignored",
        properties: {
          viewBackgroundColor: { type: "string" },
          gridSize: { type: ["number", "null"] },
          gridStep: { type: "integer" },
          gridModeEnabled: { type: "boolean" },
        },
      },
      Element: {
        type: "object",
        description: "A full Excalidraw element (as produced by Excalidraw)",
        required: ["id", "type", "version"],
        properties: {
          id: { type: "string" },
          type: { type: "string" },
          version: { type: "number" },
          versionNonce: { type: "number" },
          index: { type: ["string", "null"] },
          isDeleted: { type: "boolean" },
        },
        additionalProperties: true,
      },
      PartialElement: {
        type: "object",
        description:
          "No version: edits the element with this id, or creates one (type required). Missing fields get Excalidraw's defaults.",
        properties: {
          id: { type: "string" },
          type: {
            enum: ["rectangle", "diamond", "ellipse", "text", "line", "arrow", "freedraw", "image", "frame", "magicframe", "embeddable", "iframe"],
          },
          x: { type: "number" },
          y: { type: "number" },
          width: { type: "number" },
          height: { type: "number" },
          text: { type: "string" },
          points: { type: "array", items: { type: "array", items: { type: "number" } } },
          containerId: { type: ["string", "null"] },
          fileId: { type: ["string", "null"] },
          isDeleted: { type: "boolean" },
        },
        additionalProperties: true,
      },
      BatchResult: {
        type: "object",
        properties: {
          rev: { type: "integer" },
          results: {
            type: "array",
            items: {
              type: "object",
              properties: { id: { type: "string" }, status: { enum: ["created", "updated", "unchanged", "stale"] } },
            },
          },
          stale: { type: "array", items: ref("Element"), description: "Server copy of every element reported stale" },
        },
      },
      FileInfo: {
        type: "object",
        properties: {
          id: { type: "string" },
          mimeType: { type: "string" },
          size: { type: "integer" },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      FileData: {
        type: "object",
        properties: {
          id: { type: "string" },
          mimeType: { type: "string" },
          dataURL: { type: "string" },
          created: { type: "number", description: "Unix time in milliseconds" },
        },
      },
      CreateBoard: {
        type: "object",
        properties: {
          name: { type: "string" },
          elements: { type: "array", items: { oneOf: [ref("Element"), ref("PartialElement")] } },
          appState: ref("AppState"),
          files: { type: "object", additionalProperties: ref("FileData") },
        },
      },
      Library: {
        type: "object",
        properties: {
          libraryItems: { type: "array" },
          updatedAt: { type: ["string", "null"], format: "date-time" },
        },
      },
    },
  },
};
