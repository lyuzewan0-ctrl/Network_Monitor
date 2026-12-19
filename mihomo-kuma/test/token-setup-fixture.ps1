param([Parameter(Mandatory=$true)][string]$SetupScript)
$ErrorActionPreference = 'Stop'
# Only called by the isolated test with USERPROFILE and LOCALAPPDATA redirected
# to a temporary directory. No actual user's token is read or written.
function Read-Host {
    param([string]$Prompt, [switch]$AsSecureString)
    $fixtureSecret = New-Object System.Security.SecureString
    foreach ($fixtureCharacter in 'isolated-test-token-123'.ToCharArray()) { $fixtureSecret.AppendChar($fixtureCharacter) }
    return $fixtureSecret
}
& $SetupScript
