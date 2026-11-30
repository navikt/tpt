/**
 * Tests for the stub generation module (generate-mocks.js).
 *
 * Seam: the exported builder functions that produce stub payloads.
 * We verify that team slugs are consistent across the three stubs
 * that must agree: user-vulns, team-memberships, and teamkatalogen membership.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  generateTeamSlugs,
  buildUserVulnsPayload,
  buildTeamMembershipsPayload,
  teamkatalogenMembershipStub,
  ownershipStubs,
  generateStubs,
} from './generate-mocks.js'

const cfg = {
  nais: {
    teams: 3,
    apps_per_team: 1,
    jobs_per_team: 1,
    vulns_per_workload: 2,
    shared_cve_ratio: 0.3,
    environments: ['dev-gcp', 'prod-gcp'],
    variations: 2,
  },
  teamkatalogen: {
    nais_teams_per_user: 3,
    clusters: 1,
    product_areas: 1,
  },
}

describe('Whodis upstream fixtures', () => {
  it('keeps Team-to-repository and repository-to-Team ownership consistent', () => {
    const teams = [
      { slug: 'team-one', repositories: ['navikt/shared', 'navikt/only-one'] },
      { slug: 'team-two', repositories: ['navikt/shared'] },
    ]
    const stubs = Object.values(ownershipStubs(teams))
    for (const { slug, repositories } of teams) {
      const nais = stubs.find(s => s.response.jsonBody?.data?.team?.slug === slug)
      assert.deepEqual(nais.response.jsonBody.data.team.repositories.nodes.map(n => n.name), repositories)
      assert.ok(nais.request.bodyPatterns[0].matchesJsonPath.contains.includes(`"${slug}"`))
      const github = stubs.find(s => s.request.urlPath === `/ownership/github/orgs/navikt/teams/${slug}/repos`)
      assert.deepEqual(github.response.jsonBody.map(r => r.full_name), repositories)
      for (const repository of repositories) {
        const owners = stubs.find(s => s.request.urlPath === `/ownership/github/repos/${repository}/teams`)
        assert.deepEqual(
          owners.response.jsonBody,
          teams.filter(t => t.repositories.includes(repository)).map(t => ({ slug: t.slug, permission: 'admin' }))
        )
      }
    }
  })

  it('terminates GitHub pagination, including an exact full page', () => {
    for (const count of [0, 100, 101]) {
      const repositories = Array.from({ length: count }, (_, i) => `navikt/repo-${i}`)
      const pages = Object.values(ownershipStubs([{ slug: 'team-one', repositories }]))
        .filter(s => s.request.urlPath === '/ownership/github/orgs/navikt/teams/team-one/repos')
      assert.deepEqual(pages.flatMap(p => p.response.jsonBody.map(r => r.full_name)), repositories)
      assert.ok(pages.at(-1).response.jsonBody.length < 100)
      pages.forEach((page, index) => {
        assert.equal(page.request.queryParameters.page.equalTo, String(index + 1))
      })
    }
  })

  it('does not assign repositories to unknown Teams', () => {
    const stubs = ownershipStubs([{ slug: 'known', repositories: ['navikt/known'] }])
    assert.deepEqual(stubs['nais-unknown-team.json'].response.jsonBody, { data: { team: null } })
    assert.deepEqual(stubs['github-unknown-team.json'].response.jsonBody, [])
    assert.ok(stubs['nais-unknown-team.json'].priority > stubs['nais-known.json'].priority)
  })

  it('derives ownership from every generated user scenario and removes stale ownership mappings', t => {
    const root = mkdtempSync(join(tmpdir(), 'tpt-whodis-generator-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const mappingsDir = join(root, 'mappings')
    const schemasDir = join(root, 'schemas')
    const ownershipDir = join(mappingsDir, 'ownership')
    mkdirSync(ownershipDir, { recursive: true })
    mkdirSync(schemasDir)
    writeFileSync(join(ownershipDir, 'stale.json'), '{}')
    writeFileSync(join(ownershipDir, '.gitkeep'), '')
    const schemaSDL = `
      type Query { user: User, team: Team, teams: TeamConnection }
      type User { teams: TeamMemberConnection }
      type TeamMemberConnection { nodes: [TeamMember], pageInfo: PageInfo }
      type TeamMember { team: Team }
      type Team { slug: String, applications: ApplicationConnection, jobs: JobConnection, slackChannel: String }
      type Application { id: ID, name: String, ingresses: [Ingress], deployments: DeploymentConnection, image: ContainerImage }
      type ApplicationConnection { nodes: [Application], pageInfo: PageInfo }
      type Job { id: ID, name: String, deployments: DeploymentConnection, image: ContainerImage }
      type JobConnection { nodes: [Job], pageInfo: PageInfo }
      type Ingress { type: String }
      type DeploymentConnection { nodes: [Deployment] }
      type Deployment { repository: String, environmentName: String, createdAt: String }
      type ContainerImage { name: String, tag: String, vulnerabilities: ImageVulnerabilityConnection }
      type ImageVulnerabilityConnection { nodes: [ImageVulnerability], pageInfo: PageInfo }
      type ImageVulnerability { identifier: String, severity: String, package: String, description: String, vulnerabilityDetailsLink: String, suppression: ImageVulnerabilitySuppression }
      type ImageVulnerabilitySuppression { state: String }
      type PageInfo { hasNextPage: Boolean, endCursor: String }
      type TeamConnection { nodes: [Team], pageInfo: PageInfo }
    `
    generateStubs({ ...cfg, gcve: { variations: 1, list_size: 1 } }, {
      mappingsDir, schemasDir, testDataDir: join(root, 'test-data'), schemaSDL,
    })
    assert.ok(!readdirSync(ownershipDir).includes('stale.json'))
    assert.ok(readdirSync(ownershipDir).includes('.gitkeep'))
    const ownership = readdirSync(ownershipDir).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(join(ownershipDir, name), 'utf8')))
    const repositoriesByTeam = new Map()
    for (const filename of readdirSync(join(mappingsDir, 'nais')).filter(name => name.includes('vulns-for-user'))) {
      const payload = JSON.parse(readFileSync(join(mappingsDir, 'nais', filename), 'utf8')).response.jsonBody
      for (const { team } of payload.data.user.teams.nodes) {
        if (!repositoriesByTeam.has(team.slug)) repositoriesByTeam.set(team.slug, new Set())
        for (const workload of [...team.applications.nodes, ...team.jobs.nodes]) {
          for (const deployment of workload.deployments.nodes) {
            repositoriesByTeam.get(team.slug).add(deployment.repository)
          }
        }
      }
    }
    assert.equal(repositoriesByTeam.size, cfg.nais.teams)
    for (const [slug, repositories] of repositoriesByTeam) {
      const nais = ownership.find(stub => stub.response.jsonBody?.data?.team?.slug === slug)
      assert.deepEqual(new Set(nais.response.jsonBody.data.team.repositories.nodes.map(n => n.name)), repositories)
      for (const repository of repositories) {
        const owners = ownership.find(stub => stub.request.urlPath === `/ownership/github/repos/${repository}/teams`)
        assert.ok(owners.response.jsonBody.some(owner => owner.slug === slug))
      }
    }
  })
})

describe('generateTeamSlugs', () => {
  it('returns N slugs', () => {
    const slugs = generateTeamSlugs(5)
    assert.equal(slugs.length, 5)
  })

  it('returns unique slugs', () => {
    // Run several times to catch collisions in the random pool
    for (let i = 0; i < 10; i++) {
      const slugs = generateTeamSlugs(10)
      const unique = new Set(slugs)
      assert.equal(unique.size, slugs.length, `Duplicate slug found: ${slugs}`)
    }
  })
})

describe('slug alignment', () => {
  it('buildTeamMembershipsPayload uses the provided slugs', () => {
    const slugs = ['team-alpha', 'team-beta', 'team-gamma']
    const payload = buildTeamMembershipsPayload(cfg, slugs)
    const actual = payload.data.user.teams.nodes.map(n => n.team.slug)
    assert.deepEqual(actual, slugs)
  })

  it('buildUserVulnsPayload uses the provided slugs', () => {
    const slugs = ['team-alpha', 'team-beta', 'team-gamma']
    const payload = buildUserVulnsPayload(cfg, slugs)
    const actual = payload.data.user.teams.nodes.map(n => n.team.slug)
    assert.deepEqual(actual, slugs)
  })

  it('teamkatalogenMembershipStub uses the provided slugs', () => {
    const slugs = ['team-alpha', 'team-beta', 'team-gamma']
    const stub = teamkatalogenMembershipStub(cfg, slugs)
    const actual = stub.response.jsonBody.teams[0].naisTeams
    assert.deepEqual(actual, slugs)
  })

  it('all three stubs agree on slugs when given the same slug set', () => {
    const slugs = ['team-foo', 'team-bar']

    const vulns = buildUserVulnsPayload({ ...cfg, nais: { ...cfg.nais, teams: 2 } }, slugs)
    const memberships = buildTeamMembershipsPayload({ ...cfg, nais: { ...cfg.nais, teams: 2 } }, slugs)
    const tk = teamkatalogenMembershipStub({ ...cfg, teamkatalogen: { ...cfg.teamkatalogen, nais_teams_per_user: 2 } }, slugs)

    const vulnSlugs   = vulns.data.user.teams.nodes.map(n => n.team.slug)
    const memberSlugs = memberships.data.user.teams.nodes.map(n => n.team.slug)
    const tkSlugs     = tk.response.jsonBody.teams[0].naisTeams

    assert.deepEqual(vulnSlugs, slugs)
    assert.deepEqual(memberSlugs, slugs)
    assert.deepEqual(tkSlugs, slugs)
  })
})
