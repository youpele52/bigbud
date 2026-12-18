cmake_minimum_required(VERSION 3.20)
project(bigbud_voice_target LANGUAGES C CXX)
if(WIN32)
  add_executable(bigbud-voice-target voiceTarget.windows.cpp)
  target_compile_features(bigbud-voice-target PRIVATE cxx_std_17)
  target_link_libraries(bigbud-voice-target PRIVATE
    "${CMAKE_BINARY_DIR}/../examples/voice_delivery.lib"
    user32 ole32 oleaut32 gdi32 uuid advapi32 bcrypt ntdll userenv ws2_32 kernel32 dbghelp)
elseif(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  add_executable(bigbud-voice-target voiceTarget.linux.c)
  target_compile_features(bigbud-voice-target PRIVATE c_std_11)
  set_target_properties(bigbud-voice-target PROPERTIES LINKER_LANGUAGE CXX)
  target_link_libraries(bigbud-voice-target PRIVATE
    "${CMAKE_BINARY_DIR}/../examples/libvoice_delivery.a"
    ${CMAKE_DL_LIBS} pthread m rt util)
else()
  message(FATAL_ERROR "Unsupported voice target platform")
endif()
install(TARGETS bigbud-voice-target RUNTIME DESTINATION .)
