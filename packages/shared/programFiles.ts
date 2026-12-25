/**
 * File endings that can run code, install something or open the way to it on some platform. The one list for every
 * app: the warning before a received file is saved or opened, and the server filter "Block risky files".
 * Documents, pictures, archives (.zip) and media are never on it (macro-enabled Office files are: they run code).
 */
export const PROGRAM_EXTENSIONS: readonly string[] = [...new Set((
    // Windows: programs, installers, scripts
    'exe scr bat cmd com pif msi msp mst msix msixbundle appx appxbundle appinstaller application appref-ms gadget msu '
    + 'dll sys drv ocx cpl msc jar jnlp vb vbs vbe js jse ws wsf wsh wsc sct hta htc ps1 ps1xml ps2 ps2xml psc1 psc2 psd1 psm1 cdxml '
    + 'py pyw pyc pyz pyzw pl rb ahk au3 '
    // Windows: shortcuts, settings and help files that start things; disk images (what is inside loses the download mark)
    + 'lnk url website scf shb shs wsb reg inf ins isp chm hlp rdp diagcab diagpkg settingcontent-ms library-ms search-ms searchconnector-ms '
    + 'theme themepack deskthemepack xbap mde accde ade adp iso img vhd vhdx '
    // Office files that carry code
    + 'docm dotm xll xla xlam xlsm xlsb xltm pptm potm ppam ppsm sldm '
    // macOS and iOS
    + 'app dmg pkg mpkg command tool terminal workflow action scpt scptd applescript kext prefpane saver plugin webloc inetloc fileloc mobileconfig ipa '
    // Linux, Android, browser and editor add-ons
    + 'sh bash zsh csh ksh fish run bin appimage deb rpm snap flatpak flatpakref flatpakrepo desktop so apk apks apkm xapk aab dex crx xpi vsix'
).split(' '))];
