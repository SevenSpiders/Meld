package main

import "github.com/wailsapp/wails/v3/pkg/application"

// setMacMenu gives the menu bar of macOS the menus every app there has: Meld's own (About, Hide, Quit),
// Edit, through which the text fields get Cmd+C and the like, and Window. Meld's commands are in the
// page's menu bar. Without a menu of its own Wails sets its default one, whose View › Reload (Cmd+R) and
// Help › Learn More (which opens wails.io in Meld's window) drop the open maps without a word.
func setMacMenu(wa *application.App) {
	menu := application.NewMenu()
	menu.AddRole(application.AppMenu)
	edit := menu.AddSubmenu("Edit")
	for _, r := range []application.Role{application.Undo, application.Redo} {
		edit.AddRole(r)
	}
	edit.AddSeparator()
	for _, r := range []application.Role{application.Cut, application.Copy, application.Paste, application.SelectAll} {
		edit.AddRole(r)
	}
	window := menu.AddSubmenu("Window")
	for _, r := range []application.Role{application.Minimise, application.Zoom, application.ToggleFullscreen} {
		window.AddRole(r)
	}
	window.AddSeparator()
	window.AddRole(application.CloseWindow)
	wa.Menu.SetApplicationMenu(menu)
}
