param(
    [string]$BaseUrl = "https://thebarrensmaine.com"
)

$ErrorActionPreference = "Stop"
$base = $BaseUrl.TrimEnd("/")

function Get-SiteResponse {
    param([string]$Path)

    return Invoke-WebRequest -UseBasicParsing -Uri "$base$Path"
}

function Require-Content {
    param(
        [string]$Path,
        [string]$Expected
    )

    $response = Get-SiteResponse $Path
    if ($response.StatusCode -ne 200 -or $response.Content -notmatch $Expected) {
        throw "$Path does not contain the expected current release content."
    }
    return $response
}

function Require-Header {
    param(
        $Response,
        [string]$Name,
        [string]$Expected
    )

    $value = [string]$Response.Headers[$Name]
    if (-not $value -or $value -notmatch $Expected) {
        throw "Missing or invalid $Name header on $($Response.BaseResponse.ResponseUri)."
    }
}

$marker = Require-Content "/deployment-version.json" "reservation-management-2026-12"
$reservations = Require-Content "/reservations" "<title>U-Pick Reservations"
$admin = Require-Content "/farm-office" "<title>Reservation Admin"
$adminAlias = Require-Content "/admin" "<title>Reservation Admin"
$management = Require-Content "/manage-reservation" "<title>Manage Reservation"
$adminConfig = Require-Content "/admin-config.js" "THE_BARRENS_ADMIN"
$reservationConfig = Require-Content "/reservation-config.js" "THE_BARRENS_SQUARE"

if ($reservationConfig.Content -notmatch "environment:\s*['""]production['""]") {
    throw "Production reservation-config.js is not configured for Square production."
}
if ($reservationConfig.Content -match "sandbox-sq0idb|sandbox\.web\.squarecdn\.com") {
    throw "Production reservation-config.js still contains Square Sandbox identifiers."
}
if ($adminConfig.Content -notmatch "squareEnvironment:\s*['""]production['""]") {
    throw "Production admin-config.js is not configured for Square production."
}
if ($adminConfig.Content -match "squareupsandbox\.com|SET_SUPABASE_ANON_KEY") {
    throw "Production admin-config.js contains a Sandbox URL or placeholder key."
}
if ($reservationConfig.Content -notmatch "managementApi:\s*['""]https://[^'""]+/functions/v1/reservation-management['""]") {
    throw "Production reservation-config.js is missing the reservation management endpoint."
}
if ($adminConfig.Content -notmatch "managementApiUrl:\s*['""]https://[^'""]+/functions/v1/reservation-management['""]") {
    throw "Production admin-config.js is missing the reservation management endpoint."
}

foreach ($response in @($reservations, $admin, $adminAlias, $management)) {
    Require-Header $response "Strict-Transport-Security" "max-age=31536000"
    Require-Header $response "X-Content-Type-Options" "nosniff"
    Require-Header $response "X-Frame-Options" "DENY"
    Require-Header $response "Referrer-Policy" "strict-origin-when-cross-origin"
    Require-Header $response "Permissions-Policy" "camera=\(\)"
    Require-Header $response "Content-Security-Policy" "default-src 'self'"
    Require-Header $response "Cache-Control" "no-store"
}

Require-Header $adminConfig "Cache-Control" "no-store"
Require-Header $reservationConfig "Cache-Control" "no-store"

Write-Output "PASS: production deployment, environment, routes, and headers are current."
