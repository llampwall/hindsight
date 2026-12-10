// LOCAL-CHANGE (infinite-theater-3d, onyx/nit-reticles): new file, ported from the infinite-library's
// mapextractor/internal/himap (see third_party/README.md).
// Package himap — cui_names.go: the text of the string ids CUI screens use for their property
// names, widget types and overlay keys. A string id is the murmur3 of its text
// (mapvar.LabelHash); no tag holds the text. These were recovered on 2026-11-21 by hashing the
// printable strings of the game's executable (HaloInfinite.exe, read, never run) and keeping each
// one whose hash a screen uses: 454 property names and 295 widget types of the 464 and 301 the
// default and Forge screens use, plus one name found by dictionary (cuiDictionaryNames);
// census_hud_gamefiles_test.go names the rest the in-game HUD uses. About 360,000 candidate
// strings against about 760 ids makes a chance collision unlikely (expected 0.06); every word
// below reads as the name of its use.
package himap

import (
	"fmt"
	"sync"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// cuiPropertyNames are the property names (overlay values, animated properties, binding targets).
var cuiPropertyNames = []string{
	"aimedatradius", "allowlooping", "allownewlineinput", "angle", "applyfontscaling", "asciitext",
	"attachalignment", "autofadeinduration", "autofadeoutduration", "autoshowvirtualkeyboard",
	"autostop", "autotileu", "autotilev", "baseangle", "bitmapname", "bloomambient",
	"bloomglobalintensity", "bloomhighlight", "bloomhighlightthreshold", "bloomlayerintensitylarge",
	"bloomlayerintensitymedium", "bloomlayerintensitysmall", "bloomtintcolor", "blurspreviousscreens",
	"buttondown", "buttonleft", "buttonright", "buttonup", "centerscreenradius", "chamfer",
	"characterlimitmultiplier", "characterlist", "checkboxstate", "childrenstretchtofillremaining",
	"chromaticbasemix", "chromaticblueaberrationscalex", "chromaticblueaberrationscaley",
	"chromaticgreenaberrationscalex", "chromaticgreenaberrationscaley", "chromaticredaberrationscalex",
	"chromaticredaberrationscaley", "clipboundedcornerradius", "clipboundsbottom", "clipboundsleft",
	"clipboundsright", "clipboundstop", "coatingname", "distancefar", "distancenear",
	"donotapplyscenes", "downfocusto", "dropshadowcolor", "dropshadowenabled", "dropshadowoffsetx",
	"dropshadowoffsety", "emblemsize", "emblemtype", "enablepaginginput", "endcensorcount",
	"endcompletion", "endextrusionlength", "endextrusionoffset", "endingangle", "endpositionx",
	"endpositiony", "endstrokecolor", "endstrokeopacity", "endtaper", "eventenabled", "eventname",
	"eventtarget", "expandtobounds", "fillcolor", "fillopacity", "flip",
	"focusdirectlyinlinearnavigation", "focustarget", "fontsize", "fourthcontrolpointx",
	"fourthcontrolpointy", "gutterheight", "gutterwidth", "hasvariablesizeitems",
	"hidepreviousscreens", "horizontalflipleftboundary", "ignorehudmargins",
	"ignoreinlinearnavigation", "innerendingangle", "innerstartingangle", "inputenabled",
	"inputnumber", "isrootlevelmenu", "length", "linetype", "lockscrollwindow", "maxedgefilteramount",
	"maximumnumberofcharacters", "maxitemcountsplitscreen", "maxvalue", "mincharactersrequired",
	"minedgefilteramount", "minvalue", "multiline", "nextscenetransitionoverride", "offsetu",
	"offsetv", "paddingcharacter", "paddingcount", "paddingopacity", "parallaxname", "parameter",
	"popupmarginbottom", "popupmargintop", "popupmenu", "progressbacktint", "progressfilltint",
	"progressvalue", "prop_activate_focus_to", "prop_active", "prop_additive_blend",
	"prop_alpha_blend_mode", "prop_alpha_mask_threshold", "prop_always_show_friendly_blips",
	"prop_anchor_x", "prop_anchor_y", "prop_animation_input", "prop_animation_mode",
	"prop_animation_param", "prop_animation_start_time", "prop_ascii_text", "prop_auto_arrange",
	"prop_bitmap_flipx", "prop_bitmap_flipy", "prop_bitmap_horizontal_alignment",
	"prop_bitmap_reference", "prop_bitmap_vertical_alignment", "prop_blinking_blip_duration",
	"prop_blip_additive", "prop_blip_size", "prop_blocks_pointer_passthrough", "prop_bmask",
	"prop_bmask_blend_mode", "prop_bmask_invert", "prop_bmask_scale_to_bounds", "prop_bmask_scale_x",
	"prop_bmask_tile_mode", "prop_bool_value", "prop_bottom_border", "prop_bottom_slice_scale",
	"prop_box_selection_enabled", "prop_camera_fit_scale", "prop_category", "prop_child_ordering",
	"prop_chromatic_aberration_data_name", "prop_clip_children", "prop_clip_to_bounds",
	"prop_close_blips_visible", "prop_cmask", "prop_cmask_alpha_threshold", "prop_cmask_blend_mode",
	"prop_cmask_invert", "prop_collapse_when_not_visible", "prop_color", "prop_color_left",
	"prop_color_right", "prop_component", "prop_current_meter_value", "prop_current_value",
	"prop_custom_geo", "prop_data_context", "prop_decimal_count", "prop_delayed_initial_index_set",
	"prop_deselect_delay", "prop_digit_count", "prop_distance_from_center", "prop_down_focus_to",
	"prop_draw_on_top", "prop_drop_shadow_color", "prop_drop_shadow_enabled", "prop_drop_shadow_gamma",
	"prop_drop_shadow_mode", "prop_drop_shadow_offset_x", "prop_drop_shadow_offset_y",
	"prop_drop_shadow_radius", "prop_eat_all_input_events", "prop_edge_filter_amount", "prop_else",
	"prop_enabled", "prop_ending_bounded_angle", "prop_enforce_bounds", "prop_event",
	"prop_false_string", "prop_far_blips_visible", "prop_focus_widget", "prop_font_name",
	"prop_force_selection_changed_event", "prop_formatter",
	"prop_grid_list_enable_navigation_wrapping", "prop_height", "prop_horizontal",
	"prop_horizontal_alignment", "prop_if", "prop_initial_focused_widget",
	"prop_initial_selected_item_index", "prop_initial_value", "prop_item_count", "prop_item_name",
	"prop_item_name_string", "prop_item_source", "prop_leading_zeroes", "prop_left_border",
	"prop_left_focus_to", "prop_left_slice_scale", "prop_location_text", "prop_locked",
	"prop_long_text", "prop_loop", "prop_lua_reference", "prop_margin_bottom", "prop_margin_left",
	"prop_margin_right", "prop_margin_top", "prop_max_item_count", "prop_max_meter_value",
	"prop_maximum_height", "prop_maximum_width", "prop_meter_value_current",
	"prop_meter_value_maximum", "prop_meter_value_minimum", "prop_mid_blips_visible",
	"prop_min_meter_value", "prop_minimum_height", "prop_minimum_width",
	"prop_motion_tracker_component", "prop_narration_change_override_link", "prop_narration_mode",
	"prop_narration_name", "prop_narration_postlink", "prop_narration_prelink",
	"prop_narration_repeat_timer", "prop_narration_submode", "prop_narration_textid_override",
	"prop_number_value", "prop_object_marker", "prop_object_marker_offset", "prop_object_reference",
	"prop_object_yaw", "prop_offset_by_half_rotation", "prop_offset_x", "prop_offset_y",
	"prop_offset_z", "prop_opacity", "prop_opacity_max_close", "prop_opacity_min_far",
	"prop_orientation", "prop_padding_bottom", "prop_padding_left", "prop_padding_right",
	"prop_padding_top", "prop_pivot_x", "prop_pivot_y", "prop_position_x", "prop_position_y",
	"prop_position_z", "prop_preserve_aspect_ratio", "prop_property_type", "prop_radar_blip",
	"prop_radar_radius", "prop_range_indicator", "prop_reset", "prop_resize_height_to_content",
	"prop_resize_width_to_content", "prop_resizes", "prop_resolve_texture", "prop_right_border",
	"prop_right_focus_to", "prop_right_slice_scale", "prop_root_container", "prop_rotation_x",
	"prop_rotation_y", "prop_rotation_z", "prop_sak_utility_id", "prop_sampler_mode",
	"prop_scale_to_bounds", "prop_scale_x", "prop_scale_y", "prop_scale_z", "prop_screen_reference",
	"prop_scroll_max_item_index", "prop_scroll_min_item_index", "prop_sector_additive",
	"prop_sector_close", "prop_sector_close_elevation", "prop_sector_close_enabled", "prop_sector_far",
	"prop_sector_far_elevation", "prop_sector_far_enabled", "prop_sector_mid",
	"prop_sector_mid_elevation", "prop_sector_mid_enabled", "prop_selectable_property_name",
	"prop_selected_item_index", "prop_selection_angle_offset", "prop_sequence_index", "prop_shader",
	"prop_show_selection_when_disabled", "prop_show_selection_when_unfocused",
	"prop_slider_apply_initial_value", "prop_slider_handle_widget", "prop_slider_initial_value",
	"prop_slider_max_value", "prop_slider_min_value", "prop_slider_step_size",
	"prop_smooth_scrolling_speed", "prop_sprite_frame", "prop_sprite_skew_x", "prop_sprite_skew_y",
	"prop_starting_bounded_angle", "prop_stretch_fullscreen", "prop_stretch_fullscreen_horizontal",
	"prop_stretch_fullscreen_vertical", "prop_string", "prop_stroke_alpha", "prop_stroke_alpha_cutoff",
	"prop_stroke_alpha_cutoff_softness", "prop_stroke_gamma", "prop_stroke_width",
	"prop_subscreen_uri", "prop_text", "prop_text_font_size", "prop_text_font_weight",
	"prop_text_horizontal_alignment", "prop_text_id", "prop_text_include_descender",
	"prop_text_leading_vertical", "prop_text_resize_to_height", "prop_text_resize_to_width",
	"prop_text_scroll_speed", "prop_text_scrollable", "prop_text_tracking_horizontal",
	"prop_text_uppercasing", "prop_text_vertical_alignment", "prop_text_wrapping", "prop_texture_u0",
	"prop_texture_u1", "prop_texture_v0", "prop_texture_v1", "prop_then", "prop_thousands_separators",
	"prop_time_format", "prop_time_value", "prop_tint_blend_alpha", "prop_tint_blend_mode",
	"prop_tint_color", "prop_top_border", "prop_top_slice_scale", "prop_trigger",
	"prop_trigger_off_action", "prop_trigger_off_allow_looping", "prop_trigger_off_animation_name",
	"prop_trigger_off_auto_stop", "prop_trigger_off_finish_on_stop", "prop_trigger_on_action",
	"prop_trigger_on_allow_looping", "prop_trigger_on_animation_name", "prop_trigger_on_auto_stop",
	"prop_trigger_on_finish_on_stop", "prop_true_string", "prop_up_focus_to", "prop_value",
	"prop_variable_a", "prop_variable_b", "prop_variable_c", "prop_variable_d", "prop_variable_e",
	"prop_variable_f", "prop_variable_g", "prop_variable_h", "prop_vertical_alignment", "prop_visible",
	"prop_visible_in_screenshots", "prop_width", "prop_wrap", "radarradius", "rangeindicatorelement",
	"rastertextureid", "renderontopitem", "replicantlimit", "returnfocusto", "roundness", "rowalign",
	"scalebytextsize", "scalefar", "scaleleadingverticalwithtextsize", "scalenear", "scenehandle",
	"scenename", "sceneobjectindex", "scenetransition", "screenlayout", "scriptedmoveamount",
	"scrolltoend", "secondcontrolpointx", "secondcontrolpointy", "segmentcount", "shadertype",
	"shortenlargenumbers", "showselectionwhenparentscreeninactive", "sidecount", "skewx",
	"skipcamerasettingsupdate", "skipclearingpreviousselecteditemwhenunfocused",
	"skipfocuschainchecklistitemnarration", "skipwhitespace", "smoothscrollingenabled",
	"snapthreshold", "squishhorizontal", "squishvertical", "startcensorcount", "startcompletion",
	"startextrusionlength", "startextrusionoffset", "startingangle", "startstrokecolor",
	"startstrokeopacity", "starttaper", "stopeventname", "strokealignment", "strokecolor",
	"strokeendcap", "strokeopacity", "strokestartcap", "strokethickness", "takesfocus",
	"takesfocusinlinearnavigation", "text", "textid", "themename", "thirdcontrolpointx",
	"thirdcontrolpointy", "thumbhorizontal", "thumbvertical", "tileu", "tilev", "tracking",
	"trackingmode", "trimmethod", "typeface", "uiasyncloadallowed", "updateasyoutype",
	"updateoncancel", "upfocusto", "useinnerangle", "warpdataname",
}

// cuiWidgetTypes are the component types (widget and data context classes).
var cuiWidgetTypes = []string{
	"abilitycontrolstatedc", "abilitydc", "abilityequipment", "abilitysuit", "academydrilldc",
	"academydrillsmenudc", "academyhuddc", "academymenudc", "academynarrativecarddc",
	"academypracticemenudc", "academypracticemodedc", "academypracticemodeselectiondc",
	"accessibilitymenudc", "activerosteraddfriendsoverlaydc", "activerosterdc",
	"activerosterfireteamoptionsdc", "activerostertabdc", "alertdc", "assetdetailsdc",
	"assettabcreditsdc", "assettabmatchfilmteamlineupdc", "assettabmodesettingsdc",
	"assettabprefabsonmapdc", "assettabshareddetailsdc", "assettabtagsdc", "audiomenudc",
	"backbuttonboxscoredc", "battlepassexplainerdetailsdc", "battlepassswitcherdc",
	"bindinginprogressdc", "bitmapquad", "boostmeterdc", "bootup_sequencedc", "bugfixesdc",
	"build_version_data", "buttonwidget", "campaignupselldc", "careerrankcelebrationdc",
	"careerrankexplaineroverviewdc", "careerrankexplainerranksdc", "careerrankwidgetdc",
	"centerscoreboarddc", "challengesdc", "chatboxdc", "checkboxwidget", "collaboratoreditordc",
	"commandcenterdc", "compositiondisplaydc", "container_component", "container_widget",
	"controllermenudc", "csrexplainermedalsdc", "custom_animation", "customgamedc",
	"customgamelobbysettingsdc", "customgamesserverselectiondc", "customizationaicompanioncolordc",
	"customizationaicompanionformdc", "customizationappearancedc", "customizationarmorcoreselectiondc",
	"customizationarmoritemselectiondc", "customizationarmorsocketselectiondc",
	"customizationbackdropdc", "customizationcoreoptionsdc", "customizationcurrentprofileemblemdc",
	"customizationfiltersortitemsdc", "customizationitemoptionsdc", "customizationlandingdc",
	"customizationlimbsdc", "customizationposedc", "customizationprofiledc",
	"customizationprofileemblemcolordc", "customizationprofileemblemformdc", "customizationstancedc",
	"customizationvehiclecoreselectiondc", "customizationvehicleitemselectiondc",
	"customizationvehiclesocketselectiondc", "customizationweaponcoreselectiondc",
	"customizationweaponitemselectiondc", "customizationweaponsocketselectiondc", "customsbrowserdc",
	"damageindicatordc", "deathrecapdc", "decision_maker", "dialogdc", "downtimedc", "dragpadwidget",
	"emotemenudc", "equipmentmeterdc", "esportsdc", "eventfeeddc",
	"eventfromanimatedstringidcomponent", "explicit_shader", "expression", "flexiblegridwidget",
	"forgebudgetmeterdc", "forgebuildmenubuildspinnerdc", "forgebuildmenudc", "forgecolorpalettedc",
	"forgecontrolshelperdc", "forgedropdowndc", "forgelayerscontextmenudc", "forgelayersdc",
	"forgemenudc", "forgemonitormarqueeselectdc", "forgengscontextmenudc", "forgengslogwindowdc",
	"forgengsmaindc", "forgengsmenudc", "forgenodebrowserdc", "forgeobjectbrowserdc",
	"forgeobjectinfodc", "forgeradialmenudc", "forgeupdatesdc", "frontendpausemenudc",
	"fui_color_graded_hdr_quad_widget", "fui_emblem_quad_widget", "fui_meter_two_tone_quad_widget",
	"fui_numeric_display", "fui_text_input_widget", "fui_text_widget", "fui_textured_quad_widget",
	"fui_two_tone_gradient_quad_widget", "gameeditordc", "gamemodelobbydc",
	"gameplaycustominputpromptdc", "gameplayradialmenudc", "grapplehookindicatordc", "grid_list",
	"hcsnewsdc", "helpbardc", "hudgamestatemessagedc", "hudmargins", "hudnavpointsdc",
	"hudobjectivemessagedc", "hudrespawndc", "hudsplashmessagedc", "hudvisibilitydc", "hudwiresdc",
	"inprogressdc", "inspectsingleitemmetadatatabdc", "inspectstorebundledc", "intelligentinstalldc",
	"interactpromptdc", "interfacemenudc", "interstitialtabcontrollerdc", "inventorypeekdc",
	"iteminspectdc", "iteminspectkititemstabdc", "iteminspectnestedattachmentstabdc",
	"keyboardmousesettingsdc", "keyboardmousewaitingdc", "lastmatchreportdc",
	"layout_container_widget", "list_item_widget", "list_widget", "listitemfocussettercomponent",
	"load_installdc", "lua_component", "lua_delegate_event_handler", "medalfeedandscorecombofeeddc",
	"mediapickerdc", "mediapickertab", "menudc", "menusystemmessagefeeddc", "miniscoreboardarealistdc",
	"miniscoreboardbomblistdc", "miniscoreboardflaglistdc", "miniscoreboardlevelbardc",
	"miniscoreboardlivesremaining", "miniscoreboardplayercounter", "miniscoreboardpointbankscorebardc",
	"miniscoreboardroundresultsdc", "miniscoreboardscorebardc", "miniscoreboardskullindicator",
	"miniscoreboardstockpilecounterdc", "miniscoreboardstockpilelistdc", "miniscoreboardvipdc",
	"modemapsdc", "monitorreticledc", "motion_tracker_component", "motion_tracker_widget",
	"movieplayerdc", "mpgameresultdc", "mpmatchintrodc", "mproundresultdc", "multiplayermenudc",
	"nav_point_widget", "newmapoverviewdc", "newmapsdc", "newplaylistsdc", "newsoverlaydc",
	"nine_grid_widget", "number_animator", "number_formatter", "observerdc", "operationannouncedc",
	"operationupselldc", "overheatdc", "patchnotesdc", "pausemenudc", "performancestatsdc", "photodc",
	"photomodeeditordc", "playerinspectarmoroverlaydc", "playerinspectiondc", "playerintrodc",
	"playeroptionsdc", "playerpaneldc", "playerrecapdc", "playerspotlightdc",
	"playlistentrylistingsdc", "playlistinfodc", "playmenudc", "popupspinnerwidget",
	"postmatchboxscoredc", "postmatchmenudc", "progressionmenudc", "progressionoperationsdc",
	"progressionrankupcelebrationdc", "progressionrewardmomentdc", "progressionsummarydc",
	"purchaseoperationpassdc", "queryresultsdc", "queryshortcutsdc", "radiallistitemwidget",
	"radiallistwidget", "rastertexturequadwidget", "render_to_texture_widget", "reportmessageformdc",
	"respawntimerdc", "roundbumperdc", "roundtimer", "sandboxitemsdc", "screencalibrationdc",
	"scrollcontainerwidget", "seasonalannouncedc", "selectmodesdc", "shieldbardc",
	"simple_subscreen_widget", "skullitem", "skullitemstatetimers", "skullshuddc", "slider_widget",
	"socialiddc", "spinner_item_widget", "spinner_widget", "stacked_layout_container_widget",
	"statuspaneldc", "storefrontdc", "storeupdatesdc", "stringcensorcomponent",
	"stringtrimmercomponent", "subtitle_text_widget", "tabcontrollerdc", "taskbardc", "teamintrodc",
	"teamlineupdc", "teamselectiondc", "teamstatusdc", "textinputoverlaydc", "textpickerdc",
	"texttestsdc", "theaterfilteroverlaydc", "theaterhiddenuinotificationdc", "theaterkeymapoverlaydc",
	"theaterplayerswitchcontrolsdc", "theaterreplaycontrolsdc", "theatertimelinecontrolsdc",
	"thumbwidget", "time_formatter", "tipsdc", "titlemenudc", "transitionmanagerdc", "twitchdropsdc",
	"ugcattributiondc", "uieffectbloom", "vectorarcwidget", "vectorcurvewidget", "vectorlinewidget",
	"vectorpolygonwidget", "versioneditordc", "videomenudc", "viewonlygridlistwidget",
	"viewonlylistitemwidget", "viewonlylistwidget", "virtualcurrencydc", "weaponcradledc",
	"weaponlockingdc", "weaponreticledc", "weaponscreensdc", "weaponsightdc", "weaponzoomdc",
	"xboxinsiderdc", "zoneselectordc",
}

// cuiOverlayKeys are the resolution and theme names of overlays, and the screen pseudo-component.
var cuiOverlayKeys = []string{
	"resolution_widescreen", "resolution_widescreen_half", "resolution_widescreen_quarter",
	"resolution_standard", "resolution_standard_half", "resolution_standard_quarter", "theme_default",
	"screen",
}

// cuiDictionaryNames are names the executable's strings do not hold, found by hashing joins of
// the vocabulary's own words: prop_filter_mode (#9a863c3e, a long on textured quads) came out of
// the two-word joins, about 2.3 million candidates for 4 ids (a chance hit expected 0.002).
var cuiDictionaryNames = []string{"prop_filter_mode"}

// cuiDataContextNames are data-context property and item type names the weapon reticle screens
// bind (the shared reticle template cusc b12b25bd and the per-weapon hip reticle screens), as the
// I08 field dump resolved them (data/probe/uidump, 2026-11-19); each is the murmur3 of its text.
var cuiDataContextNames = []string{
	"reticleoutlinethickness", "reticleoutlineopacity", "autoaimvalue", "targettype", "canshootweapon",
	"charge", "hudopacity", "isvisible", "target", "hitticklist", "reticletintcolor", "zoomlevel",
	"issprinting", "ishitenemyheadshotorcritical", "ishitother", "hittickitem", "aimtarget",
	"fovadjustedaimassist_adjustedconeincanvasunitsx", "fovadjustedaimassist_adjustedconeincanvasunitsy",
	"hit_tick_list", "hit_in_animation", "layoutcontainer", "list_widget", "state",
	// The weaponreticledc property table (HaloInfinite.exe pointer table at 0x143d7b680, names
	// lowercased as the screens hash them).
	"ishitfriendly", "hit_out_animation", "bloom", "normalizedbloom", "normalizedspread",
	"aimassistautoaimangle", "zoomadjustedaimangle", "iszoomsuppressed", "magnificationlevel",
	"fovadjustedbloom_adjustedconeincanvasunitsx", "fovadjustedbloom_adjustedconeincanvasunitsy",
	"fovadjustedbloom_rawconeincanvasunitsx", "fovadjustedbloom_rawconeincanvasunitsy",
	"fovadjustedbloom_pixelsmin", "fovadjustedbloom_pixelsmax",
	"fovadjustedaimassist_rawconeincanvasunitsx", "fovadjustedaimassist_rawconeincanvasunitsy",
	"fovadjustedaimassist_pixelsmin", "fovadjustedaimassist_pixelsmax",
	"altmodetransitionfraction", "isinaltmode", "altmodetransitioninstarted", "ischargeweapon",
	"decreasingbarrelrecoveryfraction", "increasingbarrelrecoveryfraction", "isreloading",
	"hasaltfiremode", "tetheredprojectiledistance", "weaponcanbevented", "weaponisventing",
	"grappleequipped", "grapplelocationvalid", "grappleavailable",
	// Output properties of an expression and a number animator (dictionary hits).
	"prop_result_value", "prop_animated_value",
}

var (
	cuiNamesOnce sync.Once
	cuiNames     map[uint32]string
)

// CuiName returns the text of a CUI string id, or "#<id>" when it is not in the vocabulary.
func CuiName(id uint32) string {
	if n, ok := CuiNameOf(id); ok {
		return n
	}
	return fmt.Sprintf("#%08x", id)
}

// CuiNameOf returns the text of a CUI string id and whether the vocabulary holds it.
func CuiNameOf(id uint32) (string, bool) {
	cuiNamesOnce.Do(func() {
		cuiNames = map[uint32]string{}
		for _, l := range [][]string{cuiPropertyNames, cuiWidgetTypes, cuiOverlayKeys, cuiDictionaryNames, cuiDataContextNames} {
			for _, n := range l {
				cuiNames[uint32(mapvar.LabelHash(n))] = n
			}
		}
	})
	n, ok := cuiNames[id]
	return n, ok
}
