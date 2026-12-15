/**
 * New-project tab body for Projects hub.
 */

import { useNavigate } from 'react-router-dom'
import { Btn, ErrorAlert, Input, Section } from '../ui'
import { PLAN_APP_LIMIT_TITLE, PLANS_HREF } from '../../lib/useCreateProject'
import { ContainedBlock } from '../report-detail/ReportSurface'
import {
  ProjectCreatedSuccessPanel,
  type CreatedProjectInfo,
} from '../ProjectCreatedSuccessPanel'
import { HelpNote } from '../ui/HelpNote'
import type { OrgRole } from './project-models'

interface CreateError {
  message: string
  code?: string
}

export interface ProjectsCreatePanelProps {
  createdProject: CreatedProjectInfo | null
  onDismissCreated: () => void
  orgDataLoaded: boolean
  canManageProjects: boolean
  activeOrgRole: OrgRole
  /** The team the app goes into; set only when the person is in several. */
  teamName?: string | null
  onNavigateTeam: () => void
  newName: string
  onNewNameChange: (value: string) => void
  creating: boolean
  createError: CreateError | null
  onCreate: () => void
  onRetryCreate: () => void
  onClearCreateError: () => void
}

export function ProjectsCreatePanel({
  createdProject,
  onDismissCreated,
  orgDataLoaded,
  canManageProjects,
  activeOrgRole,
  teamName,
  onNavigateTeam,
  newName,
  onNewNameChange,
  creating,
  createError,
  onCreate,
  onRetryCreate,
  onClearCreateError,
}: ProjectsCreatePanelProps) {
  const navigate = useNavigate()
  return (
    <Section title="Add an app">
      {createdProject ? (
        <ProjectCreatedSuccessPanel project={createdProject} onDismiss={onDismissCreated} />
      ) : (
        <>
          {/* No grey box beside the field's ⓘ (round 3): "one per app or environment" is in the ⓘ;
              which team it lands in stays as one plain line. */}
          {teamName && (
            <HelpNote className="mb-2" data-testid="create-project-team">
              It goes into team <strong className="text-fg-secondary">{teamName}</strong>, so everyone in that team sees it.
              Switch team at the top to put it somewhere else.
            </HelpNote>
          )}
          {orgDataLoaded && !canManageProjects && (
            <ContainedBlock tone="warn" className="mb-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-xs font-semibold text-warn-foreground">
                    {activeOrgRole === 'guest'
                      ? 'You are a guest in this team'
                      : activeOrgRole === 'member' || activeOrgRole === 'viewer'
                        ? 'Owner or admin access required'
                        : 'No team found'}
                  </p>
                  <p className="mt-0.5 text-2xs text-fg-muted">
                    {activeOrgRole === 'guest'
                      ? 'You can look at the apps it shares with you. To add an app, switch to your own team at the top.'
                      : activeOrgRole === 'member' || activeOrgRole === 'viewer'
                        ? 'Ask your team owner or admin to add apps, or create your own team.'
                        : 'You need to be part of a team to add apps. Create a personal workspace first.'}
                  </p>
                </div>
                {/* A guest has no team settings to open: those are for the team's members. */}
                {activeOrgRole !== 'guest' && (
                  <Btn kind="save" glyph="plus" size="sm" variant="ghost" onClick={onNavigateTeam}>
                    {activeOrgRole ? 'Team settings' : 'Create team'}
                  </Btn>
                )}
              </div>
            </ContainedBlock>
          )}
          <div className="space-y-2">
            <div className="flex gap-2 items-end">
              <div className="flex-1">
                <Input
                  label="App name"
                  helpId="projects.create_project"
                  type="text"
                  placeholder="App name (e.g. Acme iOS app)"
                  value={newName}
                  onChange={(e) => {
                    onNewNameChange(e.target.value)
                    if (createError) onClearCreateError()
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return
                    if (!creating && newName.trim() && (!orgDataLoaded || canManageProjects)) {
                      void onCreate()
                    }
                  }}
                  aria-invalid={createError ? true : undefined}
                  aria-describedby={createError ? 'projects-create-error' : undefined}
                />
              </div>
              <Btn kind="save" glyph="plus"
                onClick={onCreate}
                disabled={creating || !newName.trim() || (orgDataLoaded && !canManageProjects)}
                loading={!orgDataLoaded && !creating}
                title={
                  orgDataLoaded && !canManageProjects
                    ? 'Only owners or admins can add apps — ask your team admin'
                    : !newName.trim()
                      ? 'Enter an app name to continue'
                      : undefined
                }
              >
                {creating ? 'Adding…' : 'Add app'}
              </Btn>
            </div>
            {createError && (
              <div id="projects-create-error">
                <ErrorAlert
                  title={
                    createError.code === 'PLAN_APP_LIMIT'
                      ? PLAN_APP_LIMIT_TITLE
                      : createError.code === 'NO_ORGANIZATION'
                      ? 'No writable team found'
                      : createError.code === 'FORBIDDEN'
                        ? 'Not allowed in this team'
                        : createError.code === 'NETWORK_ERROR'
                          ? 'Couldn\u2019t reach the server'
                          : 'Couldn\u2019t add the app'
                  }
                  message={createError.message}
                  code={createError.code}
                  actions={(() => {
                    if (createError.code === 'PLAN_APP_LIMIT') {
                      return [
                        { label: 'See plans', onClick: () => navigate(PLANS_HREF) },
                        { label: 'Dismiss', onClick: onClearCreateError },
                      ]
                    }
                    if (createError.code === 'NO_ORGANIZATION') {
                      return [
                        { label: 'Open team settings', onClick: onNavigateTeam },
                        { label: 'Dismiss', onClick: onClearCreateError },
                      ]
                    }
                    if (createError.code === 'FORBIDDEN') {
                      return [
                        { label: 'Switch team', onClick: onNavigateTeam },
                        { label: 'Dismiss', onClick: onClearCreateError },
                      ]
                    }
                    if (createError.code === 'NETWORK_ERROR') {
                      return [
                        { label: 'Try again', onClick: onRetryCreate },
                        { label: 'Dismiss', onClick: onClearCreateError },
                      ]
                    }
                    return [{ label: 'Dismiss', onClick: onClearCreateError }]
                  })()}
                />
              </div>
            )}
          </div>
        </>
      )}
    </Section>
  )
}
