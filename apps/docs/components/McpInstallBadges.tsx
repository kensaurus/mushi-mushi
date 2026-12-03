/**
 * One-click install badges for the MCP quickstart (Cursor and VS Code).
 *
 * Both images are served from the docs site itself (public/badges), never
 * from cursor.com or img.shields.io: the docs CSP allows images from this
 * site only, and a reader's browser makes no third-party request.
 * - cursor-mcp-install-{dark,light}.png: Cursor's own "Add to Cursor" artwork
 *   (also used by the landing install box).
 * - vscode-mcp-install.svg: the shields.io badge
 *   /badge/VS_Code-Add_Mushi_Mushi-0098FF?logo=visualstudiocode&logoColor=white,
 *   saved 2026-12-02.
 * scripts/docs-csp-hashes.mjs fails the docs build if any page shows an image
 * the docs CSP would block.
 */
import { publicAssetPath } from '@/lib/public-asset-path'

const CURSOR_INSTALL =
  'cursor://anysphere.cursor-deeplink/mcp/install?name=mushi&config=eyJ1cmwiOiJodHRwczovL2tlbnNhdXIudXMvbXVzaGktbXVzaGkvaG9zdGVkLW1jcC8ifQ%3D%3D'
const VSCODE_INSTALL =
  'vscode:mcp/install?%7B%22name%22%3A%22mushi%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fkensaur.us%2Fmushi-mushi%2Fhosted-mcp%2F%22%7D'

export function McpInstallBadges() {
  return (
    <p className="flex flex-wrap items-center gap-3">
      <a href={CURSOR_INSTALL} className="landing-oneclick__badge">
        {/* Dark badge on the light theme, light badge on the dark theme. */}
        <img
          className="landing-oneclick__badge-img landing-oneclick__badge-img--on-light"
          src={publicAssetPath('/badges/cursor-mcp-install-dark.png')}
          alt="Add to Cursor"
          width={169}
          height={39}
        />
        <img
          className="landing-oneclick__badge-img landing-oneclick__badge-img--on-dark"
          src={publicAssetPath('/badges/cursor-mcp-install-light.png')}
          alt=""
          aria-hidden="true"
          width={169}
          height={39}
        />
      </a>
      <a href={VSCODE_INSTALL} className="landing-oneclick__badge">
        <img
          src={publicAssetPath('/badges/vscode-mcp-install.svg')}
          alt="Add to VS Code"
          width={160}
          height={20}
          className="h-7 w-auto"
        />
      </a>
    </p>
  )
}
