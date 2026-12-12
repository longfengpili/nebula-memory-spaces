param(
    [Parameter(Mandatory)][ValidateSet('Start','Exercise','Verify','Full')][string]$Stage,
    [Parameter(Mandatory)][string]$Fixture,
    [Parameter(Mandatory)][string]$DataAgentRoot,
    [string]$PythonImage = 'python:3.11-slim',
    [string]$NodeImage = 'node:24-bookworm-slim'
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$package = (Resolve-Path (Join-Path $DataAgentRoot 'data_agent')).Path
if (-not (Test-Path -LiteralPath (Join-Path $package '__main__.py') -PathType Leaf)) { throw 'A team-enabled data-agent checkout is required.' }

function Invoke-Docker([string[]]$Arguments) {
    & docker @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker operation failed ($($Arguments[0]), exit $LASTEXITCODE)." }
}
function Test-A([string]$Mode) {
    Invoke-Docker @('exec','-u','0','nebula-phase2-client-a','python','/test/client-a.py',$Mode)
}
function Test-B([string]$Mode) {
    Invoke-Docker @('exec','-u','0','nebula-phase2-client-b','node','/nebula/scripts/team-docker-test/client-b.mjs',$Mode)
}
function Set-TestGrant([string]$Operation) {
    Invoke-Docker @('exec','nebula-phase2-server','node','scripts/team-docker-test/admin.mjs',$Operation)
}

if ($Stage -eq 'Full') { & "$PSScriptRoot/prepare.ps1" -Fixture $Fixture }
$fixturePath = (Resolve-Path $Fixture).Path
if ($Stage -in 'Start','Full') {
    $common = @('run','-d','--rm','--no-healthcheck','--network','nebula-phase2-net','--read-only',
        '--cap-drop','ALL','--security-opt','no-new-privileges','--user','0','--tmpfs','/state:mode=0700',
        '--tmpfs','/tmp','-e','HOME=/state','-e','TEST_ORIGIN=https://nebula-phase2-server:9443')
    foreach ($actor in 'a','b') {
        if (-not (Test-Path -LiteralPath "$fixturePath/client-$actor/access.nebula")) { throw "Missing fixture for $actor." }
    }
    Invoke-Docker ($common + @('--name','nebula-phase2-client-a','-e','SSL_CERT_FILE=/fixture/ca.pem',
        '-e','PYTHONDONTWRITEBYTECODE=1','-e','PYTHONPATH=/data-agent','-v',"${package}:/data-agent/data_agent:ro",'-v',"${PSScriptRoot}:/test:ro",
        '-v',"${fixturePath}/client-a:/fixture:ro",'--entrypoint','sleep',$PythonImage,'14400'))
    Invoke-Docker ($common + @('--name','nebula-phase2-client-b','-e','NODE_EXTRA_CA_CERTS=/fixture/ca.pem',
        '-v',"${repo}:/nebula:ro",'-v',"${fixturePath}/client-b:/fixture:ro",'--entrypoint','sleep',$NodeImage,'14400'))
}
if ($Stage -in 'Exercise','Full') {
    Test-A online
    Test-B online
    Invoke-Docker @('network','disconnect','nebula-phase2-net','nebula-phase2-client-a')
    try { Test-A offline }
    finally { Invoke-Docker @('network','connect','nebula-phase2-net','nebula-phase2-client-a') }
    Test-A retry
    Set-TestGrant narrow-b
    Test-B restricted
    Set-TestGrant restore-b
    $runId = [guid]::NewGuid().ToString()
    $mcpUrl = 'https://nebula-phase2-server:9443/mcp'
    Invoke-Docker @('exec','nebula-phase2-server','node','scripts/team-docker-test/admin.mjs','issue-oauth',$runId)
    try {
        Invoke-Docker @('exec','-u','0','nebula-phase2-client-b','node','/nebula/scripts/team-docker-test/remote-mcp.mjs','connect',$runId,$mcpUrl)
    } finally {
        Invoke-Docker @('exec','nebula-phase2-server','node','scripts/team-docker-test/admin.mjs','revoke-oauth',$runId)
    }
    Invoke-Docker @('exec','-u','0','nebula-phase2-client-b','node','/nebula/scripts/team-docker-test/remote-mcp.mjs','revoked',$runId,$mcpUrl)
    Set-TestGrant revoke-a
}
if ($Stage -in 'Exercise','Full','Verify') {
    Test-A revoked
    Test-B restored
}
if ($Stage -eq 'Full') {
    & "$PSScriptRoot/recover.ps1" -Fixture $Fixture
    Test-A revoked
    Test-B restored
}
