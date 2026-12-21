# Hold a key (scancode) for N seconds in the interactive session: keyhold.ps1 -Scan 0x11 -Secs 30   (0x11 = W, 0x1E = A, 0x20 = D)
param([int]$Scan=0x11, [int]$Secs=30)
Add-Type -Namespace M -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, uint d, UIntPtr e);'
Add-Type -Namespace K -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);'
function Tap($sc){ [K.U]::keybd_event(0,[byte]$sc,0x0008,[UIntPtr]::Zero); Start-Sleep -Milliseconds 120; [K.U]::keybd_event(0,[byte]$sc,0x000A,[UIntPtr]::Zero); Start-Sleep -Milliseconds 400 }
if($env:BEAMNG_START -eq '1'){ Tap 0x17; Start-Sleep -Seconds 2; Tap 0x39 }   # engine on (I), handbrake off (Space)
[K.U]::keybd_event(0, [byte]$Scan, 0x0008, [UIntPtr]::Zero)
if($env:BEAMNG_START -eq '1'){ [M.U]::mouse_event(0x0008,0,0,0,[UIntPtr]::Zero) }
$t=0; while($t -lt $Secs){ $st=@(0x1E,0x20)[($t/4)%2]; [K.U]::keybd_event(0,[byte]$st,0x0008,[UIntPtr]::Zero); for($i=0;$i -lt 40;$i++){ [M.U]::mouse_event(0x0001,[int](60*[math]::Sin($i/6)),[int](8*[math]::Cos($i/9)),0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 17 }; [K.U]::keybd_event(0,[byte]$st,0x000A,[UIntPtr]::Zero); for($i=0;$i -lt 190;$i++){ [M.U]::mouse_event(0x0001,[int](60*[math]::Sin($i/6)),[int](8*[math]::Cos($i/9)),0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 17 }; $t+=4 }
[K.U]::keybd_event(0, [byte]$Scan, 0x000A, [UIntPtr]::Zero)
if($env:BEAMNG_START -eq '1'){ [M.U]::mouse_event(0x0010,0,0,0,[UIntPtr]::Zero) }
