from setuptools import setup
import configparser
import os
import posixpath
import re
from deephaven.plugin.packaging import package_js

REPOSITORY = "https://github.com/mofojed/gigaplot"
# This package's directory in the repository, which README links are relative to
PACKAGE_DIR = "deephaven-plugin-gigaplot"
# Matches markdown links and images whose target is a path in the repository
RELATIVE_LINK = re.compile(
    r"(!?)\[([^\]]*)\]\((?!https?:|mailto:|#)([^)\s]+)((?:\s+\"[^\"]*\")?)\)"
)


def read_long_description():
    """Reads README.md with relative links made absolute, since PyPI does not resolve them."""
    config = configparser.ConfigParser()
    config.read("setup.cfg")
    version = config["metadata"]["version"]
    # Released versions link to their tag. Development builds link to main, since their tag does not exist.
    ref = "main" if "dev" in version else f"{PACKAGE_DIR}-v{version}"

    def absolute(match):
        image, text, path, title = match.groups()
        path = posixpath.normpath(posixpath.join(PACKAGE_DIR, path))
        if image:
            url = f"https://raw.githubusercontent.com/mofojed/gigaplot/{ref}/{path}"
        else:
            url = f"{REPOSITORY}/blob/{ref}/{path}"
        return f"{image}[{text}]({url}{title})"

    with open("README.md", encoding="utf-8") as readme:
        return RELATIVE_LINK.sub(absolute, readme.read())


# js_dir is the directory where the JavaScript source files are located
js_dir = "src/js/"
# dest_dir is the directory where the JavaScript source files will be copied to in the package
dest_dir = os.path.join("src/deephaven_plugin_gigaplot/_js")

package_js(js_dir, dest_dir)

setup(
    long_description=read_long_description(),
    package_data={"deephaven_plugin_gigaplot._js": ["**"]},
)
