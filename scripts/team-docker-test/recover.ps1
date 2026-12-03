param([Parameter(Mandatory)][string]$Fixture)
$ErrorActionPreference = 'Stop'
$env:PHASE2_FIXTURE = (Resolve-Path $Fixture).Path.Replace('\','/')
$env:PHASE2_DATA = "$env:PHASE2_FIXTURE/live"
foreach ($name in @('backup','restored')) {
    if (Test-Path "$Fixture/$name") { throw "Choose a fresh rehearsal; $name already exists." }
}
$service = docker compose -f "$PSScriptRoot/compose.yaml" ps -q server
if (!$service) { throw 'No running rehearsal server.' }
$owner = docker inspect $service --format '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}'
if ($owner -ne 'nebula-phase2/server') { throw 'Unexpected Compose ownership.' }
$mounted = docker inspect $service --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}'
if (-not [string]::Equals($mounted.Replace('\','/'), $env:PHASE2_DATA, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected live data mount.' }
docker stop $service
if ($LASTEXITCODE -or ((docker inspect $service --format '{{.State.Running}}') -ne 'false')) { throw 'Service still active.' }
foreach ($name in @('backup','restored')) { New-Item -ItemType Directory -Path "$Fixture/$name" | Out-Null }
docker run --rm --network none -v "${PSScriptRoot}:/check:ro" -v "${env:PHASE2_DATA}:/original:ro" -v "${env:PHASE2_FIXTURE}/backup:/backup" -v "${env:PHASE2_FIXTURE}/restored:/restored" node:24-bookworm-slim node /check/cold-copy.mjs
if ($LASTEXITCODE) { throw 'Snapshot verification failed; original service remains stopped.' }
$env:PHASE2_DATA = "$env:PHASE2_FIXTURE/restored"
docker compose -f "$PSScriptRoot/compose.yaml" up -d --force-recreate server
if ($LASTEXITCODE) { throw 'Restored instance startup failed.' }
for ($i=0; $i -lt 30; $i++) {
    docker exec nebula-phase2-server node -e "fetch(process.env.NEBULA_TEAM_ORIGIN+'/healthz').then(async r=>process.exit(Number(!r.ok || (await r.json()).mode!=='team'))).catch(()=>process.exit(1))"
    if (!$LASTEXITCODE) { break }
    Start-Sleep -Seconds 1
}
if ($LASTEXITCODE) { throw 'Restored HTTPS health check failed.' }
docker exec nebula-phase2-server node scripts/team-docker-test/admin.mjs verify-restored
if ($LASTEXITCODE) { throw 'Restored authorization checks failed.' }
