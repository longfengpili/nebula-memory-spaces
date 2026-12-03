param([Parameter(Mandatory)][string]$Fixture, [string]$OpenSSL = 'C:/Program Files/Git/usr/bin/openssl.exe')
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Fixture) { throw 'Choose a fresh fixture directory.' }
$existing = docker ps -a --filter 'name=^/nebula-phase2-server$' --format '{{.Names}}'
if ($LASTEXITCODE) { throw 'Docker is unavailable.' }
if ($existing) { throw 'A phase-2 server already exists; stop before replacing it.' }
if ((docker network ls --filter 'name=^nebula-phase2-net$' --format '{{.Name}}')) { throw 'A phase-2 network already exists.' }
$repo = (Resolve-Path "$PSScriptRoot/../..").Path
foreach ($dir in @('app/scripts','private','client-a','client-b','live')) {
    New-Item -ItemType Directory -Path (Join-Path $Fixture $dir) | Out-Null
}
[IO.File]::WriteAllText((Join-Path $Fixture 'scope.json'), '{}')
foreach ($entry in @('server.js','lib','memory','web','package.json','shared','panel.html','icon.svg')) {
    Copy-Item -LiteralPath (Join-Path $repo $entry) -Destination "$Fixture/app" -Recurse
}
Copy-Item -LiteralPath $PSScriptRoot -Destination "$Fixture/app/scripts" -Recurse
& $OpenSSL req -x509 -newkey rsa:2048 -noenc -days 3 -subj '/CN=nebula-phase2-server' -addext 'subjectAltName=DNS:nebula-phase2-server' -keyout "$Fixture/private/server.key" -out "$Fixture/private/server.pem"
if ($LASTEXITCODE) { throw 'OpenSSL failed' }
foreach ($client in @('client-a','client-b')) {
    Copy-Item -LiteralPath "$Fixture/private/server.pem" -Destination "$Fixture/$client/ca.pem"
}
$env:PHASE2_FIXTURE = (Resolve-Path $Fixture).Path.Replace('\','/')
$env:PHASE2_DATA = "$env:PHASE2_FIXTURE/live"
docker compose -f "$PSScriptRoot/compose.yaml" up -d
if ($LASTEXITCODE) { throw 'Docker Compose failed' }

for ($i=0; $i -lt 30; $i++) {
    docker exec nebula-phase2-server node -e "fetch(process.env.NEBULA_TEAM_ORIGIN+'/healthz').then(async r=>process.exit(Number(!r.ok || (await r.json()).mode!=='team'))).catch(()=>process.exit(1))"
    if (!$LASTEXITCODE) { break }
    Start-Sleep -Seconds 1
}
if ($LASTEXITCODE) { throw 'HTTPS health check failed.' }
docker exec nebula-phase2-server node scripts/team-docker-test/admin.mjs issue
if ($LASTEXITCODE) { throw 'Fixture credential issuance failed.' }
